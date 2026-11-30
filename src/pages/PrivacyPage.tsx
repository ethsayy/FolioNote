import { Link } from 'react-router-dom';
import { ArrowLeft } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { ThemeToggle } from '../components/ThemeToggle';

export function PrivacyPage() {
  const { user } = useAuth();

  return (
    <div className="min-h-screen bg-[var(--bg-canvas)] text-[var(--text-primary)]">
      <div className="mx-auto max-w-3xl px-4 py-10 sm:px-6">
        <Link
          to={user ? '/settings' : '/login'}
          className="inline-flex items-center gap-2 text-sm font-medium text-[var(--accent-primary)] hover:underline"
        >
          <ArrowLeft className="h-4 w-4" aria-hidden="true" />
          <span>{user ? 'Back to Settings' : 'Back to Sign in'}</span>
        </Link>

        <article className="mt-6 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-6 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            Privacy &amp; AI Processing Notice
          </h1>
          <p className="mt-2 text-sm text-[var(--text-secondary)]">
            How FolioNote handles accounts, uploaded study files, and Gemini AI processing.
          </p>

          <div className="mt-6 space-y-6 text-sm leading-relaxed text-[var(--text-primary)]">
            <section>
              <h2 className="text-base font-semibold">Minimal account information</h2>
              <p className="mt-1.5 text-[var(--text-secondary)]">
                FolioNote asks only for a username and password. No email address or phone
                number is collected. Passwords and one-time recovery keys are stored only as
                salted cryptographic hashes.
              </p>
            </section>

            <section>
              <h2 className="text-base font-semibold">Private library isolation</h2>
              <p className="mt-1.5 text-[var(--text-secondary)]">
                Your notes, study groups, custom formatting profiles, uploads, DOCX exports,
                and quizzes are private to your account. They are never shared publicly by
                default or used to train shared formatting styles for other users.
              </p>
            </section>

            <section>
              <h2 className="text-base font-semibold">Gemini API processing disclosure</h2>
              <p className="mt-1.5 text-[var(--text-secondary)]">
                When you generate notes, custom formatting profiles, or quizzes, extracted text
                from your selected material is sent server-side to the Google Gemini API.
                Under the Gemini free tier, Google&apos;s terms note that submitted prompts may
                be used to improve Google&apos;s products. Under a paid Gemini API tier,
                submitted content is not used for model improvement. Do not upload sensitive
                personal, financial, or confidential school records.
              </p>
            </section>

            <section>
              <h2 className="text-base font-semibold">Account deletion</h2>
              <p className="mt-1.5 text-[var(--text-secondary)]">
                You may permanently delete your account from Settings by re-entering your
                password and typing your exact username. All notes, groups, quizzes, custom
                profiles, and stored files are removed before your username is released.
              </p>
            </section>
          </div>
        </article>
      </div>

      {!user ? (
        <div className="fixed bottom-5 right-5 z-30">
          <ThemeToggle persistToAccount={false} showLabel />
        </div>
      ) : null}
    </div>
  );
}
