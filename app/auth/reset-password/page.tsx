'use client'

import { Suspense, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { Eye, EyeOff } from 'lucide-react'
import { authClient } from '@/lib/auth-client'

/** The page a reset email links to: pick a new password, then straight back to login. */
function ResetForm() {
  const token = useSearchParams().get('token')
  const [password, setPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')
  const [show, setShow] = useState(false)
  const [loading, setLoading] = useState(false)
  const [message, setMessage] = useState<{ type: 'error' | 'success'; text: string } | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setMessage(null)
    if (!token) return setMessage({ type: 'error', text: 'This link is missing its code. Ask for a new reset link.' })
    if (password !== confirmPassword) return setMessage({ type: 'error', text: 'Passwords do not match.' })
    if (password.length < 8) return setMessage({ type: 'error', text: 'Password must be at least 8 characters.' })

    setLoading(true)
    const { error } = await authClient.resetPassword({ newPassword: password, token })
    if (error) {
      setMessage({ type: 'error', text: error.message ?? 'That link has expired. Ask for a new one.' })
      setLoading(false)
    } else {
      setMessage({ type: 'success', text: 'Password updated. Taking you to log in…' })
      setTimeout(() => { window.location.href = '/login' }, 1200)
    }
  }

  const inputClass = 'w-full bg-bg-white border border-border rounded-sm px-4 py-2.5 pr-11 text-caption focus:outline-none focus:border-primary transition-colors'

  return (
    <div className="min-h-screen flex items-center justify-center px-4 bg-bg-cream">
      <div className="w-full max-w-md">
        <div className="text-center mb-10">
          <img src="/logo.svg" alt="Caashflow" className="h-16 w-auto mx-auto" />
        </div>
        <div className="bg-bg-white rounded-lg shadow-card p-8">
          <div className="text-center mb-6">
            <h2 className="text-h3 font-bold text-text-heading">Set a new password</h2>
            <p className="text-caption text-text-muted mt-1">Choose a new password for your account.</p>
          </div>
          <form onSubmit={handleSubmit} className="space-y-5">
            {[
              { label: 'New password', value: password, set: setPassword, placeholder: '8+ characters' },
              { label: 'Confirm password', value: confirmPassword, set: setConfirmPassword, placeholder: 'Type it again' },
            ].map((f) => (
              <div key={f.label}>
                <label className="text-caption font-semibold text-text-heading block mb-1.5">{f.label}</label>
                <div className="relative">
                  <input
                    type={show ? 'text' : 'password'}
                    required
                    minLength={8}
                    value={f.value}
                    onChange={(e) => f.set(e.target.value)}
                    placeholder={f.placeholder}
                    className={inputClass}
                  />
                  <button
                    type="button"
                    onClick={() => setShow((v) => !v)}
                    aria-label={show ? 'Hide password' : 'Show password'}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-heading transition-colors"
                  >
                    {show ? <EyeOff size={16} /> : <Eye size={16} />}
                  </button>
                </div>
              </div>
            ))}
            {message && (
              <div className={`p-3 rounded-sm text-caption font-medium ${message.type === 'error' ? 'bg-warning/10 text-warning' : 'bg-success/10 text-success'}`}>
                {message.text}
              </div>
            )}
            <button
              type="submit"
              disabled={loading}
              className="w-full bg-primary-teal text-text-inverse rounded-full px-5 py-2.5 text-label font-bold hover:opacity-90 transition-opacity disabled:opacity-50"
            >
              {loading ? 'Saving…' : 'Save new password'}
            </button>
          </form>
        </div>
      </div>
    </div>
  )
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={null}>
      <ResetForm />
    </Suspense>
  )
}
