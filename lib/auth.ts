import 'server-only'
import { betterAuth } from 'better-auth'
import { drizzleAdapter } from 'better-auth/adapters/drizzle'
import { APIError } from 'better-auth/api'
import { nextCookies } from 'better-auth/next-js'
import { and, eq, isNull, sql } from 'drizzle-orm'
import { db, schema } from '@/lib/db'

const APP_NAME = 'Caashflow'

/** Only these emails can create an account (comma-separated). Empty = anyone. */
const allowed = (process.env.ALLOW_SIGNUP_EMAILS ?? '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean)

/** Postmark, like the other apps. Without a token (local dev) the email goes to the server log. */
async function sendEmail(to: string, subject: string, text: string) {
  const token = process.env.POSTMARK_TOKEN
  if (!token) {
    console.log(`\n[email to ${to}] ${subject}\n${text}\n`)
    return
  }
  try {
    await fetch('https://api.postmarkapp.com/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Postmark-Server-Token': token },
      body: JSON.stringify({ From: process.env.EMAIL_FROM, To: to, Subject: subject, TextBody: text, MessageStream: 'outbound' }),
    })
  } catch (e) {
    console.error('Email failed', e)
  }
}

export const auth = betterAuth({
  appName: APP_NAME,
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  emailAndPassword: {
    enabled: true,
    minPasswordLength: 8,
    sendResetPassword: async ({ user, url }) => {
      await sendEmail(
        user.email,
        `Reset your ${APP_NAME} password`,
        `Set a new password here (the link works for one hour):\n\n${url}\n\nIf you didn't ask for this, you can ignore it.`
      )
    },
  },
  // Columns are snake_case (rows match the app's types); tell Better Auth which is which
  user: { fields: { emailVerified: 'email_verified', createdAt: 'created_at', updatedAt: 'updated_at' } },
  session: {
    expiresIn: 60 * 60 * 24 * 30,
    updateAge: 60 * 60 * 24,
    fields: { expiresAt: 'expires_at', ipAddress: 'ip_address', userAgent: 'user_agent', userId: 'user_id', createdAt: 'created_at', updatedAt: 'updated_at' },
  },
  account: {
    fields: {
      accountId: 'account_id', providerId: 'provider_id', userId: 'user_id', accessToken: 'access_token',
      refreshToken: 'refresh_token', idToken: 'id_token', accessTokenExpiresAt: 'access_token_expires_at',
      refreshTokenExpiresAt: 'refresh_token_expires_at', createdAt: 'created_at', updatedAt: 'updated_at',
    },
  },
  verification: { fields: { expiresAt: 'expires_at', createdAt: 'created_at', updatedAt: 'updated_at' } },
  databaseHooks: {
    user: {
      create: {
        before: async (u) => {
          if (allowed.length && !allowed.includes(u.email.toLowerCase())) {
            throw new APIError('FORBIDDEN', { message: `${APP_NAME} is family-only for now. Ask Enrika for an invite.` })
          }
          return { data: u }
        },
        // A family member waiting by email (moved over from Supabase, or invited) is linked
        // the first time they sign up with it, along with their old profile.
        after: async (u) => {
          const waiting = await db
            .update(schema.team_members)
            .set({ user_id: u.id })
            .where(and(isNull(schema.team_members.user_id), eq(sql`lower(${schema.team_members.email})`, u.email.toLowerCase())))
            .returning({ legacy: schema.team_members.legacy_user_id })
          for (const w of waiting) {
            if (w.legacy) await db.update(schema.user_profiles).set({ user_id: u.id }).where(eq(schema.user_profiles.user_id, w.legacy))
          }
        },
      },
    },
  },
  plugins: [nextCookies()],
})
