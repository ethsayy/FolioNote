import { useState } from 'react';
import { Link } from 'react-router-dom';
import { FolderPlus, NotebookText, Search, SlidersHorizontal } from 'lucide-react';
import {
  QUIZ_QUESTION_TYPES,
  validateQuizConfig,
  type QuizQuestionTypeId,
} from '../shared/fileValidation';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Checkbox } from '../components/ui/Checkbox';
import { Dialog } from '../components/ui/Dialog';
import { Slider } from '../components/ui/Slider';

type SortOption = 'newest' | 'oldest' | 'modified' | 'alpha';

export function NotesPage() {
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('newest');
  const [activeGroup, setActiveGroup] = useState<'all' | 'ungrouped'>('all');

  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [groupNotice, setGroupNotice] = useState<string | null>(null);

  const [quizDialogOpen, setQuizDialogOpen] = useState(false);
  const [questionCount, setQuestionCount] = useState(10);
  const [selectedTypes, setSelectedTypes] = useState<QuizQuestionTypeId[]>([
    'multiple_choice',
    'identification',
  ]);
  const [quizNotice, setQuizNotice] = useState<string | null>(null);

  const toggleQuestionType = (id: QuizQuestionTypeId, checked: boolean) => {
    setQuizNotice(null);
    setSelectedTypes((prev) =>
      checked ? [...prev, id] : prev.filter((item) => item !== id)
    );
  };

  const handleValidateQuizConfig = () => {
    const check = validateQuizConfig({ questionCount, selectedTypes });
    if (!check.valid) {
      setQuizNotice(check.error);
      return;
    }
    setQuizNotice(
      `Configured ${questionCount} questions across ${selectedTypes.length} type(s). Quiz generation activates in Phase 6 once notes exist.`
    );
  };

  const handleGroupSubmit = () => {
    if (!newGroupName.trim()) {
      setGroupNotice('Enter a group name such as Science, Math, or History.');
      return;
    }
    setGroupNotice('Persistent study group storage connects in Phase 5.');
  };

  return (
    <div className="space-y-6">
      <section className="flex flex-col gap-3 border-b border-[var(--border-hairline)] pb-6 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text-primary)] sm:text-3xl">
            Notes Library
          </h1>
          <p className="mt-1 text-sm text-[var(--text-secondary)]">
            Search, organize into study groups, export DOCX files, and generate quizzes.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <Button
            variant="secondary"
            onClick={() => {
              setGroupNotice(null);
              setGroupDialogOpen(true);
            }}
          >
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            <span>New group</span>
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              setQuizNotice(null);
              setQuizDialogOpen(true);
            }}
          >
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            <span>Quiz options</span>
          </Button>
        </div>
      </section>

      {/* Filter & Search Toolbar */}
      <section className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div
          role="tablist"
          aria-label="Study group filters"
          className="inline-flex items-center gap-1 self-start rounded-lg bg-[var(--bg-subtle)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeGroup === 'all'}
            onClick={() => setActiveGroup('all')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
              activeGroup === 'all'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            All notes
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeGroup === 'ungrouped'}
            onClick={() => setActiveGroup('ungrouped')}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 cursor-pointer ${
              activeGroup === 'ungrouped'
                ? 'bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-2xs font-semibold'
                : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            }`}
          >
            Ungrouped
          </button>
        </div>

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[var(--text-secondary)]"
              aria-hidden="true"
            />
            <input
              type="search"
              aria-label="Search notes"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search notes by title…"
              className="w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] py-2 pl-9 pr-3.5 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-secondary)]/65 focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20 sm:w-64"
            />
          </div>

          <select
            aria-label="Sort notes"
            value={sortBy}
            onChange={(e) => setSortBy(e.target.value as SortOption)}
            className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
          >
            <option value="newest">Newest first</option>
            <option value="oldest">Oldest first</option>
            <option value="modified">Recently modified</option>
            <option value="alpha">Alphabetical (A–Z)</option>
          </select>
        </div>
      </section>

      {/* Scrollable Library Region */}
      <section aria-label="Notes collection" className="max-h-[60vh] overflow-y-auto pr-0.5">
        <Card className="p-10 text-center">
          <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent-soft-text)]">
            <NotebookText className="h-5 w-5" aria-hidden="true" />
          </div>
          <h2 className="mt-4 text-lg font-semibold text-[var(--text-primary)]">
            {searchQuery.trim() ? `No notes matching "${searchQuery}"` : 'No saved notes yet'}
          </h2>
          <p className="mx-auto mt-2 max-w-lg text-sm leading-relaxed text-[var(--text-secondary)]">
            Once note generation and rich-text editing are connected in Phases 4–5, your
            saved notes, multi-select actions, and DOCX exports will appear in this scrollable
            library.
          </p>
          <div className="mt-5 flex justify-center">
            <Link
              to="/"
              className="inline-flex items-center justify-center rounded-lg bg-[var(--accent-primary)] px-4 py-2 text-sm font-semibold text-white hover:bg-[var(--accent-primary-hover)] whitespace-nowrap shrink-0"
            >
              Go to Quick Upload
            </Link>
          </div>
        </Card>
      </section>

      {/* Create Group Dialog */}
      <Dialog
        open={groupDialogOpen}
        onClose={() => setGroupDialogOpen(false)}
        title="Create study group"
        description="Organize related notes by subject or course."
      >
        <div className="space-y-4">
          <div>
            <label
              htmlFor="notes-new-group-input"
              className="block text-sm font-medium text-[var(--text-primary)]"
            >
              Group name
            </label>
            <input
              id="notes-new-group-input"
              type="text"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              placeholder="e.g. Science, Math, English, History"
              className="mt-1.5 w-full rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3.5 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent-primary)] focus:outline-none focus:ring-2 focus:ring-[var(--accent-primary)]/20"
            />
          </div>

          {groupNotice ? (
            <p className="rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-subtle)] p-3 text-xs text-[var(--text-primary)]">
              {groupNotice}
            </p>
          ) : null}

          <div className="flex justify-end gap-3 pt-2">
            <Button variant="ghost" onClick={() => setGroupDialogOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" onClick={handleGroupSubmit}>
              Create group
            </Button>
          </div>
        </div>
      </Dialog>

      {/* Quiz Configuration Preview Dialog (Slider + Checkbox menu) */}
      <Dialog
        open={quizDialogOpen}
        onClose={() => setQuizDialogOpen(false)}
        title="Configure quiz generation"
        description="Choose how many questions and which question types to include from selected notes."
      >
        <div className="space-y-5">
          <Slider
            label="Number of questions"
            min={5}
            max={50}
            value={questionCount}
            unitLabel="questions"
            onChange={(val) => {
              setQuizNotice(null);
              setQuestionCount(val);
            }}
          />

          <fieldset className="space-y-2.5">
            <legend className="text-sm font-medium text-[var(--text-primary)]">
              Question types (select at least one)
            </legend>
            <div className="grid grid-cols-1 gap-2.5">
              {QUIZ_QUESTION_TYPES.map((qType) => (
                <Checkbox
                  key={qType.id}
                  checked={selectedTypes.includes(qType.id)}
                  onChange={(checked) => toggleQuestionType(qType.id, checked)}
                  label={qType.label}
                  description={qType.description}
                />
              ))}
            </div>
          </fieldset>

          <div className="rounded-lg bg-[var(--bg-subtle)]/75 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
            Selected:{' '}
            <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
              {questionCount}
            </span>{' '}
            questions ·{' '}
            <span className="font-medium text-[var(--text-primary)]">
              {selectedTypes.length > 0
                ? selectedTypes
                    .map((id) => QUIZ_QUESTION_TYPES.find((t) => t.id === id)?.label)
                    .join(', ')
                : 'None selected'}
            </span>
          </div>

          {quizNotice ? (
            <p
              role="alert"
              className={`rounded-lg border p-3 text-xs ${
                selectedTypes.length === 0
                  ? 'border-red-500/35 bg-red-500/10 text-red-700 dark:text-red-300'
                  : 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-primary)]'
              }`}
            >
              {quizNotice}
            </p>
          ) : null}

          <div className="flex justify-end gap-3 border-t border-[var(--border-hairline)] pt-4">
            <Button variant="ghost" onClick={() => setQuizDialogOpen(false)}>
              Close
            </Button>
            <Button variant="primary" onClick={handleValidateQuizConfig}>
              Check configuration
            </Button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
