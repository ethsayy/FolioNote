import assert from 'node:assert/strict';
import test from 'node:test';
import {
  filterAndSortSchoolAssignments,
  formatAssignmentTypeLabel,
  formatDurationRange,
  formatFileAccessStateLabel,
  formatModuleItemTypeLabel,
  formatSchoolDateTime,
  formatSubmissionStateLabel,
  getEffectiveEstimate,
  groupAssignmentsByCourse,
  selectHomeIncompleteAssignments,
  selectUpcomingCourseAssignments,
  type AssignableForFormatting,
  type AssignableWithEstimate,
} from './schoolFormatters';

function makeAssignment(
  id: string,
  overrides: Partial<AssignableForFormatting> = {}
): AssignableForFormatting {
  return {
    id,
    title: `Assignment ${id}`,
    dueAt: null,
    dueAtRaw: null,
    assignmentType: 'file_upload',
    submissionState: 'unsubmitted',
    isCompleted: false,
    isRemovedUpstream: false,
    ...overrides,
  };
}

function makeRichAssignment(
  id: string,
  overrides: Partial<AssignableWithEstimate> = {}
): AssignableWithEstimate {
  return {
    ...makeAssignment(id, overrides),
    courseId: 'course-1',
    courseName: 'Biology 101',
    courseCode: 'BIO-101',
    estimate: null,
    ...overrides,
  };
}

test('selectHomeIncompleteAssignments selects up to 4 nearest items and separates overdue (oldest first) and upcoming (earliest first)', () => {
  const now = Date.parse('2026-10-10T12:00:00Z');
  const items: AssignableForFormatting[] = [
    makeAssignment('completed', { dueAt: '2026-10-10T15:00:00Z', isCompleted: true }),
    makeAssignment('removed', { dueAt: '2026-10-10T16:00:00Z', isRemovedUpstream: true }),
    makeAssignment('overdue-far', { dueAt: '2026-09-25T12:00:00Z' }), // 15d ago
    makeAssignment('overdue-old-near', { dueAt: '2026-10-08T12:00:00Z' }), // 2d ago
    makeAssignment('overdue-recent', { dueAt: '2026-10-09T12:00:00Z' }), // 1d ago
    makeAssignment('upcoming-1', { dueAt: '2026-10-11T12:00:00Z' }), // +1d
    makeAssignment('upcoming-2', { dueAt: '2026-10-13T12:00:00Z' }), // +3d
    makeAssignment('upcoming-far', { dueAt: '2026-10-25T12:00:00Z' }), // +15d
    makeAssignment('undated', { dueAt: null, dueAtRaw: null }),
  ];

  const buckets = selectHomeIncompleteAssignments(items, now, 4);

  assert.equal(buckets.totalIncomplete, 7);
  assert.deepEqual(
    buckets.overdue.map((a) => a.id),
    ['overdue-old-near', 'overdue-recent']
  );
  assert.deepEqual(
    buckets.upcoming.map((a) => a.id),
    ['upcoming-1', 'upcoming-2']
  );
  assert.deepEqual(buckets.noDueDate, []);
});

test('selectHomeIncompleteAssignments fills remaining slots from noDueDate when fewer than 4 dated items exist', () => {
  const now = Date.parse('2026-10-10T12:00:00Z');
  const items: AssignableForFormatting[] = [
    makeAssignment('upcoming-1', { dueAt: '2026-10-12T12:00:00Z' }),
    makeAssignment('undated-1'),
    makeAssignment('undated-2'),
    makeAssignment('undated-3'),
    makeAssignment('undated-4'),
  ];

  const buckets = selectHomeIncompleteAssignments(items, now, 4);
  assert.deepEqual(buckets.upcoming.map((a) => a.id), ['upcoming-1']);
  assert.deepEqual(
    buckets.noDueDate.map((a) => a.id),
    ['undated-1', 'undated-2', 'undated-3']
  );
});

test('selectUpcomingCourseAssignments returns max 2 upcoming incomplete items ordered earliest first', () => {
  const now = Date.parse('2026-10-10T12:00:00Z');
  const items: AssignableForFormatting[] = [
    makeAssignment('overdue', { dueAt: '2026-10-09T12:00:00Z' }),
    makeAssignment('completed', { dueAt: '2026-10-11T09:00:00Z', isCompleted: true }),
    makeAssignment('later', { dueAt: '2026-10-20T12:00:00Z' }),
    makeAssignment('second', { dueAt: '2026-10-14T12:00:00Z' }),
    makeAssignment('first', { dueAt: '2026-10-11T12:00:00Z' }),
    makeAssignment('undated'),
  ];

  const selected = selectUpcomingCourseAssignments(items, now, 2);
  assert.deepEqual(selected.map((a) => a.id), ['first', 'second']);
});

test('formatSchoolDateTime honors course IANA time zone and explicit offsets with safe fallback', () => {
  const la = formatSchoolDateTime('2026-10-05T23:59:00-07:00', 'America/Los_Angeles');
  assert.ok(la);
  assert.match(la.formatted, /Oct 5, 2026/);
  assert.match(la.formatted, /11:59 PM/);

  const fallback = formatSchoolDateTime('2026-10-05T23:59:00Z', 'Invalid/Zone_Name');
  assert.ok(fallback);
  assert.ok(fallback.formatted.length > 0);

  assert.equal(formatSchoolDateTime(null, 'America/Los_Angeles'), null);
  assert.equal(formatSchoolDateTime('not-a-date', 'America/Los_Angeles'), null);
});

test('label formatters normalize known Canvas types and unknown fallbacks cleanly', () => {
  assert.equal(formatAssignmentTypeLabel('quiz'), 'Quiz');
  assert.equal(formatAssignmentTypeLabel('external_tool'), 'External tool');
  assert.equal(formatAssignmentTypeLabel('something_weird'), 'Other / unspecified');

  assert.equal(formatSubmissionStateLabel('submitted', true), 'Submitted');
  assert.equal(formatSubmissionStateLabel('unsubmitted', false), 'Not submitted');
  assert.equal(formatSubmissionStateLabel('unknown', true), 'Completed');

  assert.equal(formatFileAccessStateLabel('available'), 'Available');
  assert.equal(formatFileAccessStateLabel('locked'), 'Locked');

  assert.equal(formatModuleItemTypeLabel('ExternalUrl'), 'External link');
  assert.equal(formatModuleItemTypeLabel('SubHeader'), 'Section header');

  assert.equal(formatDurationRange(30, 45), '30–45 min');
  assert.equal(formatDurationRange(45, 45), '45 min');
  assert.equal(formatDurationRange(60, 90), '1h – 1h 30m');
  assert.equal(formatDurationRange(null, null), 'Not estimated');
});

test('getEffectiveEstimate prefers student override while preserving AI estimate metadata', () => {
  const unestimated = getEffectiveEstimate(null);
  assert.equal(unestimated.source, 'none');
  assert.equal(unestimated.difficulty, null);

  const aiOnly = getEffectiveEstimate({
    aiDifficulty: 3,
    aiMinMinutes: 40,
    aiMaxMinutes: 60,
    aiAssignmentType: 'essay',
    aiConfidence: 'medium',
    aiReason: 'Short analytical response based on primary source reading.',
    aiModel: 'gemini-3.1-flash-lite',
    aiEstimatedAt: '2026-10-09T10:00:00Z',
    studentDifficulty: null,
    studentMinMinutes: null,
    studentMaxMinutes: null,
    studentOverriddenAt: null,
  });
  assert.equal(aiOnly.source, 'ai');
  assert.equal(aiOnly.difficulty, 3);
  assert.equal(aiOnly.midpointMinutes, 50);
  assert.equal(aiOnly.hasStudentOverride, false);

  const overridden = getEffectiveEstimate({
    aiDifficulty: 3,
    aiMinMinutes: 40,
    aiMaxMinutes: 60,
    aiAssignmentType: 'essay',
    aiConfidence: 'medium',
    aiReason: 'Short analytical response.',
    aiModel: 'gemini-3.1-flash-lite',
    aiEstimatedAt: '2026-10-09T10:00:00Z',
    studentDifficulty: 5,
    studentMinMinutes: 90,
    studentMaxMinutes: 120,
    studentOverriddenAt: '2026-10-09T11:00:00Z',
  });
  assert.equal(overridden.source, 'student');
  assert.equal(overridden.difficulty, 5);
  assert.equal(overridden.minMinutes, 90);
  assert.equal(overridden.maxMinutes, 120);
  assert.equal(overridden.aiDifficulty, 3);
  assert.equal(overridden.hasAiEstimate, true);
  assert.equal(overridden.hasStudentOverride, true);
});

test('filterAndSortSchoolAssignments filters and sorts in both directions with unestimated/undated items last', () => {
  const now = Date.parse('2026-10-10T12:00:00Z');
  const a1 = makeRichAssignment('easy-soon', {
    title: 'Mitosis Quiz',
    courseId: 'bio',
    courseName: 'Biology',
    dueAt: '2026-10-11T12:00:00Z',
    assignmentType: 'quiz',
    estimate: {
      aiDifficulty: 2,
      aiMinMinutes: 15,
      aiMaxMinutes: 25,
      aiAssignmentType: 'quiz',
      aiConfidence: 'high',
      aiReason: 'Quick review quiz.',
      aiModel: 'gemini',
      aiEstimatedAt: '2026-10-09T12:00:00Z',
      studentDifficulty: null,
      studentMinMinutes: null,
      studentMaxMinutes: null,
      studentOverriddenAt: null,
    },
  });
  const a2 = makeRichAssignment('hard-later', {
    title: 'Cell Lab Essay',
    courseId: 'bio',
    courseName: 'Biology',
    dueAt: '2026-10-14T12:00:00Z',
    assignmentType: 'essay',
    estimate: {
      aiDifficulty: 2,
      aiMinMinutes: 20,
      aiMaxMinutes: 30,
      aiAssignmentType: 'essay',
      aiConfidence: 'medium',
      aiReason: 'AI underestimated',
      aiModel: 'gemini',
      aiEstimatedAt: '2026-10-09T12:00:00Z',
      studentDifficulty: 5,
      studentMinMinutes: 90,
      studentMaxMinutes: 150,
      studentOverriddenAt: '2026-10-09T13:00:00Z',
    },
  });
  const a3 = makeRichAssignment('overdue-unest', {
    title: 'Primary Source Worksheet',
    courseId: 'hist',
    courseName: 'History',
    dueAt: '2026-10-08T12:00:00Z',
    assignmentType: 'file_upload',
    estimate: null,
  });
  const a4 = makeRichAssignment('graded-undated', {
    title: 'Syllabus Check',
    courseId: 'hist',
    courseName: 'History',
    dueAt: null,
    submissionState: 'graded',
    isCompleted: true,
    assignmentType: 'online_text',
    estimate: {
      aiDifficulty: 1,
      aiMinMinutes: 5,
      aiMaxMinutes: 10,
      aiAssignmentType: 'online_text',
      aiConfidence: 'high',
      aiReason: 'Short check-in.',
      aiModel: 'gemini',
      aiEstimatedAt: '2026-10-09T12:00:00Z',
      studentDifficulty: null,
      studentMinMinutes: null,
      studentMaxMinutes: null,
      studentOverriddenAt: null,
    },
  });

  const all = [a1, a2, a3, a4];

  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { sortBy: 'due_date', sortDir: 'asc' }, now).map((x) => x.id),
    ['overdue-unest', 'easy-soon', 'hard-later', 'graded-undated']
  );
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { sortBy: 'due_date', sortDir: 'desc' }, now).map((x) => x.id),
    ['hard-later', 'easy-soon', 'overdue-unest', 'graded-undated']
  );
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { sortBy: 'difficulty', sortDir: 'asc' }, now).map((x) => x.id),
    ['graded-undated', 'easy-soon', 'hard-later', 'overdue-unest']
  );
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { sortBy: 'difficulty', sortDir: 'desc' }, now).map((x) => x.id),
    ['hard-later', 'easy-soon', 'graded-undated', 'overdue-unest']
  );
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { sortBy: 'duration', sortDir: 'desc' }, now).map((x) => x.id),
    ['hard-later', 'easy-soon', 'graded-undated', 'overdue-unest']
  );

  // Filters
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { search: 'mitosis' }, now).map((x) => x.id),
    ['easy-soon']
  );
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { courseId: 'hist', status: 'overdue' }, now).map((x) => x.id),
    ['overdue-unest']
  );
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { status: 'graded' }, now).map((x) => x.id),
    ['graded-undated']
  );
  assert.deepEqual(
    filterAndSortSchoolAssignments(all, { status: 'no_due_date' }, now).map((x) => x.id),
    ['graded-undated']
  );

  // Grouping
  const grouped = groupAssignmentsByCourse(all);
  assert.deepEqual(
    grouped.map((g) => g.courseName),
    ['Biology', 'History']
  );
  assert.equal(grouped[0].assignments.length, 2);
});

