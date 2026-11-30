export interface AssignableForFormatting {
  id: string;
  title: string;
  dueAt: string | null;
  dueAtRaw: string | null;
  assignmentType: string;
  submissionState: string;
  isCompleted: boolean;
  isRemovedUpstream?: boolean;
  courseTimeZone?: string | null;
}

export interface HomeAssignmentBuckets<T extends AssignableForFormatting> {
  overdue: T[];
  upcoming: T[];
  noDueDate: T[];
  totalIncomplete: number;
}

function parseDueMs(dueAt: string | null, dueAtRaw: string | null): number | null {
  const candidate = dueAt ?? dueAtRaw;
  if (!candidate) return null;
  const ms = Date.parse(candidate);
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Selects up to `maxTotal` (default 4) incomplete assignments for School Home,
 * prioritizing the nearest due dates across upcoming and overdue while preserving
 * separated upcoming (earliest first) and overdue (oldest overdue first) groups.
 */
export function selectHomeIncompleteAssignments<T extends AssignableForFormatting>(
  assignments: ReadonlyArray<T>,
  nowMs: number = Date.now(),
  maxTotal = 4
): HomeAssignmentBuckets<T> {
  const incomplete = assignments.filter((a) => !a.isCompleted && !a.isRemovedUpstream);

  const datedOverdue: Array<{ item: T; dueMs: number }> = [];
  const datedUpcoming: Array<{ item: T; dueMs: number }> = [];
  const noDueDatePool: T[] = [];

  for (const item of incomplete) {
    const dueMs = parseDueMs(item.dueAt, item.dueAtRaw);
    if (dueMs === null) {
      noDueDatePool.push(item);
    } else if (dueMs < nowMs) {
      datedOverdue.push({ item, dueMs });
    } else {
      datedUpcoming.push({ item, dueMs });
    }
  }

  // Pick up to `maxTotal` nearest dated items overall by distance from nowMs
  const allDated = [...datedOverdue, ...datedUpcoming].sort((a, b) => {
    const distA = Math.abs(a.dueMs - nowMs);
    const distB = Math.abs(b.dueMs - nowMs);
    if (distA !== distB) return distA - distB;
    // Tie-break: upcoming before overdue, then earlier dueMs first
    if (a.dueMs >= nowMs && b.dueMs < nowMs) return -1;
    if (a.dueMs < nowMs && b.dueMs >= nowMs) return 1;
    return a.dueMs - b.dueMs;
  });

  const selectedDated = allDated.slice(0, maxTotal);

  const overdue = selectedDated
    .filter((entry) => entry.dueMs < nowMs)
    .sort((a, b) => a.dueMs - b.dueMs) // Oldest overdue first
    .map((entry) => entry.item);

  const upcoming = selectedDated
    .filter((entry) => entry.dueMs >= nowMs)
    .sort((a, b) => a.dueMs - b.dueMs) // Earliest upcoming first
    .map((entry) => entry.item);

  const remainingSlots = Math.max(0, maxTotal - (overdue.length + upcoming.length));
  const noDueDate = noDueDatePool.slice(0, remainingSlots);

  return {
    overdue,
    upcoming,
    noDueDate,
    totalIncomplete: incomplete.length,
  };
}

/**
 * Selects up to `limit` (default 2) upcoming incomplete assignments for a single course,
 * ordered earliest due date first.
 */
export function selectUpcomingCourseAssignments<T extends AssignableForFormatting>(
  assignments: ReadonlyArray<T>,
  nowMs: number = Date.now(),
  limit = 2
): T[] {
  const dated: Array<{ item: T; dueMs: number }> = [];
  for (const item of assignments) {
    if (item.isCompleted || item.isRemovedUpstream) continue;
    const dueMs = parseDueMs(item.dueAt, item.dueAtRaw);
    if (dueMs === null || dueMs < nowMs) continue;
    dated.push({ item, dueMs });
  }

  dated.sort((a, b) => a.dueMs - b.dueMs);
  return dated.slice(0, limit).map((entry) => entry.item);
}

/**
 * Formats an assignment due timestamp using the course's IANA time zone when valid,
 * falling back cleanly to the host/browser time zone without stripping explicit source offsets.
 */
export function formatSchoolDateTime(
  isoOrRaw: string | null | undefined,
  courseTimeZone?: string | null
): { formatted: string; timeZoneLabel: string } | null {
  if (!isoOrRaw) return null;
  const ms = Date.parse(isoOrRaw);
  if (Number.isNaN(ms)) return null;
  const date = new Date(ms);

  const formatWithZone = (tz?: string) => {
    const formatter = new Intl.DateTimeFormat('en-US', {
      month: 'short',
      day: 'numeric',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
      timeZoneName: 'short',
      ...(tz ? { timeZone: tz } : {}),
    });
    const parts = formatter.formatToParts(date);
    const tzPart = parts.find((p) => p.type === 'timeZoneName')?.value ?? tz ?? 'Local';
    return {
      formatted: formatter.format(date),
      timeZoneLabel: tzPart,
    };
  };

  if (courseTimeZone && courseTimeZone.trim()) {
    try {
      return formatWithZone(courseTimeZone.trim());
    } catch {
      // Fallback if Canvas returned a non-IANA zone label
    }
  }

  return formatWithZone();
}

export function formatAssignmentTypeLabel(rawType: string | null | undefined): string {
  switch ((rawType ?? '').toLowerCase()) {
    case 'quiz':
      return 'Quiz';
    case 'discussion':
      return 'Discussion';
    case 'file_upload':
      return 'File upload';
    case 'online_text':
      return 'Online text';
    case 'external_tool':
      return 'External tool';
    case 'on_paper':
      return 'On paper';
    case 'ungraded':
      return 'Ungraded';
    case 'online_submission':
      return 'Online submission';
    case 'essay':
      return 'Essay';
    default:
      return 'Other / unspecified';
  }
}

export function formatSubmissionStateLabel(
  rawState: string | null | undefined,
  isCompleted?: boolean
): string {
  const normalized = (rawState ?? '').toLowerCase();
  switch (normalized) {
    case 'graded':
      return 'Graded';
    case 'submitted':
      return 'Submitted';
    case 'pending_review':
      return 'Pending review';
    case 'excused':
      return 'Excused';
    case 'missing':
      return 'Missing';
    case 'unsubmitted':
      return 'Not submitted';
    default:
      return isCompleted ? 'Completed' : 'Not submitted';
  }
}

export function formatFileAccessStateLabel(state: string | null | undefined): string {
  switch (state) {
    case 'available':
      return 'Available';
    case 'locked':
      return 'Locked';
    case 'hidden':
      return 'Hidden';
    case 'restricted':
      return 'Restricted';
    default:
      return 'Unavailable';
  }
}

export function formatModuleItemTypeLabel(rawType: string | null | undefined): string {
  switch (rawType) {
    case 'Assignment':
      return 'Assignment';
    case 'Page':
      return 'Page';
    case 'File':
      return 'File';
    case 'ExternalUrl':
      return 'External link';
    case 'ExternalTool':
      return 'External tool';
    case 'Discussion':
      return 'Discussion';
    case 'Quiz':
      return 'Quiz';
    case 'SubHeader':
      return 'Section header';
    default:
      return rawType?.trim() || 'Item';
  }
}

export interface AssignmentEstimateShape {
  aiDifficulty: number | null;
  aiMinMinutes: number | null;
  aiMaxMinutes: number | null;
  aiAssignmentType: string | null;
  aiConfidence: 'low' | 'medium' | 'high' | null;
  aiReason: string | null;
  aiModel: string | null;
  aiEstimatedAt: string | null;
  studentDifficulty: number | null;
  studentMinMinutes: number | null;
  studentMaxMinutes: number | null;
  studentOverriddenAt: string | null;
}

export interface AssignableWithEstimate extends AssignableForFormatting {
  courseId: string;
  courseName: string;
  courseCode?: string | null;
  estimate: AssignmentEstimateShape | null;
}

export interface EffectiveAssignmentEstimate {
  source: 'student' | 'ai' | 'none';
  difficulty: number | null;
  minMinutes: number | null;
  maxMinutes: number | null;
  midpointMinutes: number | null;
  hasStudentOverride: boolean;
  hasAiEstimate: boolean;
  aiDifficulty: number | null;
  aiMinMinutes: number | null;
  aiMaxMinutes: number | null;
  aiAssignmentType: string | null;
  aiConfidence: 'low' | 'medium' | 'high' | null;
  aiReason: string | null;
  aiModel: string | null;
  aiEstimatedAt: string | null;
  studentOverriddenAt: string | null;
}

export function getEffectiveEstimate(
  estimate: AssignmentEstimateShape | null | undefined
): EffectiveAssignmentEstimate {
  const hasStudentOverride = Boolean(
    estimate &&
      estimate.studentDifficulty !== null &&
      estimate.studentMinMinutes !== null &&
      estimate.studentMaxMinutes !== null
  );
  const hasAiEstimate = Boolean(
    estimate &&
      estimate.aiDifficulty !== null &&
      estimate.aiMinMinutes !== null &&
      estimate.aiMaxMinutes !== null
  );

  if (hasStudentOverride && estimate) {
    const min = estimate.studentMinMinutes!;
    const max = estimate.studentMaxMinutes!;
    return {
      source: 'student',
      difficulty: estimate.studentDifficulty!,
      minMinutes: min,
      maxMinutes: max,
      midpointMinutes: (min + max) / 2,
      hasStudentOverride: true,
      hasAiEstimate,
      aiDifficulty: estimate.aiDifficulty,
      aiMinMinutes: estimate.aiMinMinutes,
      aiMaxMinutes: estimate.aiMaxMinutes,
      aiAssignmentType: estimate.aiAssignmentType,
      aiConfidence: estimate.aiConfidence,
      aiReason: estimate.aiReason,
      aiModel: estimate.aiModel,
      aiEstimatedAt: estimate.aiEstimatedAt,
      studentOverriddenAt: estimate.studentOverriddenAt,
    };
  }

  if (hasAiEstimate && estimate) {
    const min = estimate.aiMinMinutes!;
    const max = estimate.aiMaxMinutes!;
    return {
      source: 'ai',
      difficulty: estimate.aiDifficulty!,
      minMinutes: min,
      maxMinutes: max,
      midpointMinutes: (min + max) / 2,
      hasStudentOverride: false,
      hasAiEstimate: true,
      aiDifficulty: estimate.aiDifficulty,
      aiMinMinutes: estimate.aiMinMinutes,
      aiMaxMinutes: estimate.aiMaxMinutes,
      aiAssignmentType: estimate.aiAssignmentType,
      aiConfidence: estimate.aiConfidence,
      aiReason: estimate.aiReason,
      aiModel: estimate.aiModel,
      aiEstimatedAt: estimate.aiEstimatedAt,
      studentOverriddenAt: estimate.studentOverriddenAt,
    };
  }

  return {
    source: 'none',
    difficulty: null,
    minMinutes: null,
    maxMinutes: null,
    midpointMinutes: null,
    hasStudentOverride: false,
    hasAiEstimate: false,
    aiDifficulty: null,
    aiMinMinutes: null,
    aiMaxMinutes: null,
    aiAssignmentType: null,
    aiConfidence: null,
    aiReason: null,
    aiModel: null,
    aiEstimatedAt: null,
    studentOverriddenAt: null,
  };
}

function formatSingleMinutes(minutes: number): string {
  const rounded = Math.max(0, Math.round(minutes));
  if (rounded < 60) {
    return `${rounded} min`;
  }
  const hours = Math.floor(rounded / 60);
  const rem = rounded % 60;
  return rem === 0 ? `${hours}h` : `${hours}h ${rem}m`;
}

export function formatDurationRange(
  minMinutes: number | null | undefined,
  maxMinutes: number | null | undefined
): string {
  if (minMinutes == null || maxMinutes == null) return 'Not estimated';
  const min = Math.max(0, Math.round(minMinutes));
  const max = Math.max(min, Math.round(maxMinutes));
  if (min === max) {
    return formatSingleMinutes(min);
  }
  if (max < 60) {
    return `${min}–${max} min`;
  }
  return `${formatSingleMinutes(min)} – ${formatSingleMinutes(max)}`;
}

export function formatConfidenceLabel(
  confidence: 'low' | 'medium' | 'high' | null | undefined
): string {
  switch (confidence) {
    case 'high':
      return 'High confidence';
    case 'medium':
      return 'Medium confidence';
    case 'low':
      return 'Low confidence';
    default:
      return 'Estimated';
  }
}

export type SchoolAssignmentStatusFilter =
  | 'all'
  | 'upcoming'
  | 'overdue'
  | 'submitted'
  | 'graded'
  | 'no_due_date';

export type SchoolAssignmentSortBy = 'due_date' | 'difficulty' | 'duration';
export type SchoolAssignmentSortDir = 'asc' | 'desc';

export interface SchoolAssignmentFilterOptions {
  search?: string;
  courseId?: string;
  status?: SchoolAssignmentStatusFilter;
  assignmentType?: string;
  sortBy?: SchoolAssignmentSortBy;
  sortDir?: SchoolAssignmentSortDir;
  includeRemoved?: boolean;
}

export function classifyAssignmentStatus(
  assignment: AssignableForFormatting,
  nowMs: number = Date.now()
): Exclude<SchoolAssignmentStatusFilter, 'all'> {
  const sub = (assignment.submissionState ?? '').toLowerCase();
  if (sub === 'graded') return 'graded';
  if (
    assignment.isCompleted ||
    sub === 'submitted' ||
    sub === 'pending_review' ||
    sub === 'excused'
  ) {
    return 'submitted';
  }
  const dueMs = parseDueMs(assignment.dueAt, assignment.dueAtRaw);
  if (dueMs === null) return 'no_due_date';
  return dueMs < nowMs ? 'overdue' : 'upcoming';
}

export function matchesAssignmentStatusFilter(
  assignment: AssignableForFormatting,
  status: SchoolAssignmentStatusFilter,
  nowMs: number = Date.now()
): boolean {
  if (status === 'all') return true;
  const dueMs = parseDueMs(assignment.dueAt, assignment.dueAtRaw);
  const sub = (assignment.submissionState ?? '').toLowerCase();

  switch (status) {
    case 'graded':
      return sub === 'graded';
    case 'submitted':
      return (
        assignment.isCompleted ||
        sub === 'submitted' ||
        sub === 'graded' ||
        sub === 'pending_review' ||
        sub === 'excused'
      );
    case 'overdue':
      return !assignment.isCompleted && dueMs !== null && dueMs < nowMs;
    case 'upcoming':
      return !assignment.isCompleted && dueMs !== null && dueMs >= nowMs;
    case 'no_due_date':
      return dueMs === null;
  }
}

export function filterAndSortSchoolAssignments<T extends AssignableWithEstimate>(
  assignments: ReadonlyArray<T>,
  options: SchoolAssignmentFilterOptions = {},
  nowMs: number = Date.now()
): T[] {
  const searchQuery = (options.search ?? '').trim().toLowerCase();
  const courseFilter = options.courseId && options.courseId !== 'all' ? options.courseId : null;
  const statusFilter = options.status ?? 'all';
  const typeFilter =
    options.assignmentType && options.assignmentType !== 'all'
      ? options.assignmentType.toLowerCase()
      : null;
  const sortBy = options.sortBy ?? 'due_date';
  const sortDir = options.sortDir ?? 'asc';
  const dirSign = sortDir === 'desc' ? -1 : 1;

  const filtered = assignments.filter((item) => {
    if (!options.includeRemoved && item.isRemovedUpstream) return false;
    if (courseFilter && item.courseId !== courseFilter) return false;
    if (searchQuery && !item.title.toLowerCase().includes(searchQuery)) return false;
    if (!matchesAssignmentStatusFilter(item, statusFilter, nowMs)) return false;
    if (typeFilter && (item.assignmentType ?? 'other').toLowerCase() !== typeFilter) return false;
    return true;
  });

  return [...filtered].sort((a, b) => {
    const dueA = parseDueMs(a.dueAt, a.dueAtRaw);
    const dueB = parseDueMs(b.dueAt, b.dueAtRaw);

    if (sortBy === 'difficulty') {
      const estA = getEffectiveEstimate(a.estimate);
      const estB = getEffectiveEstimate(b.estimate);
      if (estA.difficulty !== null && estB.difficulty === null) return -1;
      if (estA.difficulty === null && estB.difficulty !== null) return 1;
      if (estA.difficulty !== null && estB.difficulty !== null && estA.difficulty !== estB.difficulty) {
        return (estA.difficulty - estB.difficulty) * dirSign;
      }
      if (
        estA.midpointMinutes !== null &&
        estB.midpointMinutes !== null &&
        estA.midpointMinutes !== estB.midpointMinutes
      ) {
        return (estA.midpointMinutes - estB.midpointMinutes) * dirSign;
      }
    } else if (sortBy === 'duration') {
      const estA = getEffectiveEstimate(a.estimate);
      const estB = getEffectiveEstimate(b.estimate);
      if (estA.midpointMinutes !== null && estB.midpointMinutes === null) return -1;
      if (estA.midpointMinutes === null && estB.midpointMinutes !== null) return 1;
      if (
        estA.midpointMinutes !== null &&
        estB.midpointMinutes !== null &&
        estA.midpointMinutes !== estB.midpointMinutes
      ) {
        return (estA.midpointMinutes - estB.midpointMinutes) * dirSign;
      }
      if (estA.difficulty !== null && estB.difficulty !== null && estA.difficulty !== estB.difficulty) {
        return (estA.difficulty - estB.difficulty) * dirSign;
      }
    } else {
      // due_date
      if (dueA !== null && dueB === null) return -1;
      if (dueA === null && dueB !== null) return 1;
      if (dueA !== null && dueB !== null && dueA !== dueB) {
        return (dueA - dueB) * dirSign;
      }
    }

    // Tie-breakers: dated before undated (ascending), then title
    if (dueA !== null && dueB === null) return -1;
    if (dueA === null && dueB !== null) return 1;
    if (dueA !== null && dueB !== null && dueA !== dueB) {
      return dueA - dueB;
    }
    return a.title.localeCompare(b.title);
  });
}

export interface GroupedCourseAssignments<T extends AssignableWithEstimate> {
  courseId: string;
  courseName: string;
  courseCode: string | null;
  assignments: T[];
}

export function groupAssignmentsByCourse<T extends AssignableWithEstimate>(
  assignments: ReadonlyArray<T>
): GroupedCourseAssignments<T>[] {
  const byCourse = new Map<string, GroupedCourseAssignments<T>>();
  for (const item of assignments) {
    let group = byCourse.get(item.courseId);
    if (!group) {
      group = {
        courseId: item.courseId,
        courseName: item.courseName,
        courseCode: item.courseCode ?? null,
        assignments: [],
      };
      byCourse.set(item.courseId, group);
    }
    group.assignments.push(item);
  }
  return Array.from(byCourse.values()).sort((a, b) =>
    a.courseName.localeCompare(b.courseName)
  );
}

