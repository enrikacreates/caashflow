'use client'

import { useState, useEffect, Suspense } from 'react'
import { authClient } from '@/lib/auth-client'
import { acceptInvite } from '@/app/actions/team'
import { useSearchParams } from 'next/navigation'
import { Eye, EyeOff } from 'lucide-react'
import { resetChromeAway } from '@/components/layout/useAutoHideChrome'

function LoginForm() {
  const searchParams = useSearchParams()
  const inviteToken = searchParams.get('invite')
  const initialMode = searchParams.get('mode') === 'signup' ? 'signup' : 'login'

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [mode, setMode] = useState<'login' | 'signup' | 'forgot'>(initialMode)
  const [showPassword, setShowPassword] = useState(false)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null)

  // Sync mode if URL param changes
  // A fresh login gets the full logo and footer art again
  useEffect(() => { resetChromeAway() }, [])

  useEffect(() => {
    setMode(initialMode)
  }, [initialMode])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setLoading(true)
    setMessage(null)

    if (mode === 'forgot') {
      const { error } = await authClient.requestPasswordReset({ email, redirectTo: '/auth/reset-password' })
      setMessage(error
        ? { type: 'error', text: error.message ?? 'Could not send the reset link. Please try again.' }
        : { type: 'success', text: 'If that email has an account, a reset link is on its way.' })
      setLoading(false)
      return
    }

    const { error } = mode === 'login'
      ? await authClient.signIn.email({ email, password })
      : await authClient.signUp.email({ email, password, name: email.split('@')[0] })
    if (error) {
      setMessage({ type: 'error', text: error.message ?? 'Something went wrong. Please try again.' })
      setLoading(false)
      return
    }
    // Signed in: join the family from an invite link, if there was one
    if (inviteToken) await acceptInvite(inviteToken).catch(() => {})
    window.location.href = '/'
  }

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-bg-cream">
      <div className="w-full max-w-md">
        {/* Logo — SVG, centered, big */}
        <div className="text-center mb-10">
          <img
            src="/logo.svg"
            alt="Caashflow"
            className="h-16 w-auto mx-auto"
          />
        </div>

        {inviteToken && mode !== 'forgot' && (
          <div className="bg-primary/10 rounded-lg px-5 py-4 mb-6 text-center">
            <div className="text-2xl mb-1">🏠</div>
            <p className="text-caption font-bold text-text-heading">You have a household invite!</p>
            <p className="text-caption text-text-muted mt-1">
              {mode === 'signup'
                ? 'Create an account below to accept it.'
                : 'Log in to join the household.'}
            </p>
          </div>
        )}

        {/* Card — shadow, no border */}
        <div className="bg-bg-white rounded-lg shadow-card p-8">
          {mode === 'forgot' ? (
            <>
              <div className="text-center mb-6">
                <div className="text-3xl mb-2">🔑</div>
                <h2 className="text-h3 font-bold text-text-heading">Reset Password</h2>
                <p className="text-caption text-text-muted mt-1">
                  Enter your email and we&apos;ll send you a reset link.
                </p>
              </div>

              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label className="text-caption font-semibold text-text-heading block mb-1.5">Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full bg-bg-white border border-border rounded-sm px-4 py-2.5 text-caption focus:outline-none focus:border-primary transition-colors"
                    placeholder="you@example.com"
                  />
                </div>

                {message && (
                  <div
                    className={`p-3 rounded-sm text-caption font-medium ${
                      message.type === 'error'
                        ? 'bg-warning/10 text-warning'
                        : 'bg-success/10 text-success'
                    }`}
                  >
                    {message.text}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-primary-teal text-text-inverse rounded-full px-5 py-2.5 text-label font-bold hover:opacity-90 transition-opacity disabled:opacity-50"
                >
                  {loading ? 'Sending...' : 'Send Reset Link'}
                </button>
              </form>

              <button
                onClick={() => { setMode('login'); setMessage(null) }}
                className="w-full text-center text-caption text-primary font-semibold mt-4 hover:underline transition-opacity"
              >
                Back to Login
              </button>
            </>
          ) : (
            <>
              {/* Login / Sign Up toggle — pill style */}
              <div className="flex bg-surface-beige rounded-full p-1 mb-8">
                <button
                  onClick={() => setMode('login')}
                  className={`flex-1 py-2.5 rounded-full text-caption font-bold transition-all ${
                    mode === 'login'
                      ? 'bg-bg-white text-text-heading shadow-sm'
                      : 'text-text-muted hover:text-text-heading'
                  }`}
                >
                  Log In
                </button>
                <button
                  onClick={() => setMode('signup')}
                  className={`flex-1 py-2.5 rounded-full text-caption font-bold transition-all ${
                    mode === 'signup'
                      ? 'bg-bg-white text-text-heading shadow-sm'
                      : 'text-text-muted hover:text-text-heading'
                  }`}
                >
                  Sign Up
                </button>
              </div>

              <form onSubmit={handleSubmit} className="space-y-5">
                <div>
                  <label className="text-caption font-semibold text-text-heading block mb-1.5">Email</label>
                  <input
                    type="email"
                    required
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full bg-bg-white border border-border rounded-sm px-4 py-2.5 text-caption focus:outline-none focus:border-primary transition-colors"
                    placeholder="you@example.com"
                  />
                </div>
                <div>
                  <label className="text-caption font-semibold text-text-heading block mb-1.5">Password</label>
                  <div className="relative">
                    <input
                      type={showPassword ? 'text' : 'password'}
                      required
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                      className="w-full bg-bg-white border border-border rounded-sm px-4 py-2.5 pr-11 text-caption focus:outline-none focus:border-primary transition-colors"
                      placeholder={mode === 'signup' ? 'Create a password (8+ characters)' : 'Your password'}
                      minLength={8}
                    />
                    <button
                      type="button"
                      onClick={() => setShowPassword((v) => !v)}
                      aria-label={showPassword ? 'Hide password' : 'Show password'}
                      className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-heading transition-colors"
                    >
                      {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
                    </button>
                  </div>
                </div>

                {mode === 'login' && (
                  <div className="text-right -mt-2">
                    <button
                      type="button"
                      onClick={() => { setMode('forgot'); setMessage(null) }}
                      className="text-caption text-text-muted hover:text-primary font-semibold transition-colors"
                    >
                      Forgot password?
                    </button>
                  </div>
                )}

                {message && (
                  <div
                    className={`p-3 rounded-sm text-caption font-medium ${
                      message.type === 'error'
                        ? 'bg-warning/10 text-warning'
                        : 'bg-success/10 text-success'
                    }`}
                  >
                    {message.text}
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full bg-primary-teal text-text-inverse rounded-full px-5 py-2.5 text-label font-bold hover:opacity-90 transition-opacity disabled:opacity-50"
                >
                  {loading ? 'Loading...' : mode === 'login' ? 'Log In' : 'Create Account'}
                </button>
              </form>
            </>
          )}
        </div>
      </div>
    </div>
  )
}

export default function LoginPage() {
  return (
    <Suspense
      fallback={
        <div className="min-h-screen flex items-center justify-center bg-bg-cream">
          <div className="text-caption text-text-muted">Loading...</div>
        </div>
      }
    >
      <LoginForm />
    </Suspense>
  )
}
