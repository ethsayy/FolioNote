import type { NoteSummaryRecord } from '../shared/schemas';

export type NoteSortOption = 'newest' | 'oldest' | 'modified' | 'alpha';

export interface FilterAndSortNotesOptions {
  groupId?: string;
  search?: string;
  sort?: NoteSortOption;
}

export function filterAndSortNotes(
  notes: NoteSummaryRecord[],
  options: FilterAndSortNotesOptions = {}
): NoteSummaryRecord[] {
  const groupId = options.groupId?.trim() || 'all';
  const query = options.search?.trim().toLowerCase() || '';
  const sort: NoteSortOption = options.sort || 'newest';

  const filtered = notes.filter((note) => {
    if (groupId === 'ungrouped') {
      if (note.groupId !== null) return false;
    } else if (groupId !== 'all') {
      if (note.groupId !== groupId) return false;
    }

    if (query) {
      const haystacks = [
        note.title,
        note.subject || '',
        note.excerpt || '',
        note.groupName || '',
        note.formattingProfileName || '',
        ...(note.sourceFileNames || []),
      ];
      const matches = haystacks.some((field) => field.toLowerCase().includes(query));
      if (!matches) return false;
    }

    return true;
  });

  const sorted = [...filtered];
  sorted.sort((a, b) => {
    if (sort === 'alpha') {
      const cmp = a.title.localeCompare(b.title, undefined, { sensitivity: 'base' });
      if (cmp !== 0) return cmp;
      return b.createdAt.localeCompare(a.createdAt);
    }
    if (sort === 'oldest') {
      return a.createdAt.localeCompare(b.createdAt);
    }
    if (sort === 'modified') {
      return b.updatedAt.localeCompare(a.updatedAt);
    }
    return b.createdAt.localeCompare(a.createdAt);
  });

  return sorted;
}
