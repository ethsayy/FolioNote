import test from 'node:test';
import assert from 'node:assert/strict';
import { filterAndSortNotes } from './noteFilters';
import {
  getWorkspaceCache,
  invalidateWorkspaceCache,
  setWorkspaceCache,
  setWorkspaceCacheUser,
} from './workspaceCache';
import type { NoteSummaryRecord } from '../shared/schemas';

const SAMPLE_NOTES: NoteSummaryRecord[] = [
  {
    id: 'n1',
    userId: 'u1',
    groupId: 'g-bio',
    groupName: 'Biology',
    title: 'Cellular Respiration',
    subject: 'Biology',
    formattingProfileName: 'Cornell',
    translatedToEnglish: false,
    docxExportStatus: 'ready',
    sourceFileNames: ['respiration_slides.pptx'],
    excerpt: 'ATP synthesis in mitochondria and glycolysis pathway.',
    revision: 1,
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-02T12:00:00.000Z',
  },
  {
    id: 'n2',
    userId: 'u1',
    groupId: null,
    groupName: null,
    title: 'Actuator Kinematics',
    subject: 'Robotics',
    formattingProfileName: 'Technical Spec',
    translatedToEnglish: false,
    docxExportStatus: 'ready',
    sourceFileNames: ['robotics_lesson3.docx'],
    excerpt: 'Servo motor torque curves and planetary gear ratios.',
    revision: 2,
    createdAt: '2026-10-03T10:00:00.000Z',
    updatedAt: '2026-10-03T10:30:00.000Z',
  },
  {
    id: 'n3',
    userId: 'u1',
    groupId: 'g-rob',
    groupName: 'Robotics',
    title: 'PID Control Loops',
    subject: 'Control Systems',
    formattingProfileName: 'Standard',
    translatedToEnglish: false,
    docxExportStatus: 'ready',
    sourceFileNames: ['pid_handout.pdf'],
    excerpt: 'Proportional, integral, and derivative tuning.',
    revision: 1,
    createdAt: '2026-10-02T09:00:00.000Z',
    updatedAt: '2026-10-05T18:00:00.000Z',
  },
];

test('filterAndSortNotes filters by groupId, ungrouped, and search across metadata', () => {
  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { groupId: 'all' }).map((n) => n.id),
    ['n2', 'n3', 'n1']
  );

  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { groupId: 'ungrouped' }).map((n) => n.id),
    ['n2']
  );

  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { groupId: 'g-rob' }).map((n) => n.id),
    ['n3']
  );

  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { search: 'robotics_lesson3.docx' }).map((n) => n.id),
    ['n2']
  );

  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { search: 'mitochondria' }).map((n) => n.id),
    ['n1']
  );
});

test('filterAndSortNotes handles all sort orders accurately', () => {
  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { sort: 'oldest' }).map((n) => n.id),
    ['n1', 'n3', 'n2']
  );
  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { sort: 'modified' }).map((n) => n.id),
    ['n3', 'n2', 'n1']
  );
  assert.deepEqual(
    filterAndSortNotes(SAMPLE_NOTES, { sort: 'alpha' }).map((n) => n.id),
    ['n2', 'n1', 'n3']
  );
});

test('workspaceCache isolates entries per user and clears cleanly on switch/logout', () => {
  setWorkspaceCacheUser(null);
  assert.equal(getWorkspaceCache('notes'), undefined);

  setWorkspaceCacheUser('user-a');
  setWorkspaceCache('notes:list', [{ id: 'a1' }]);
  setWorkspaceCache('school:courses', [{ id: 'c1' }]);
  assert.deepEqual(getWorkspaceCache('notes:list'), [{ id: 'a1' }]);

  // Prefix invalidation removes targeted slice only
  invalidateWorkspaceCache('notes:');
  assert.equal(getWorkspaceCache('notes:list'), undefined);
  assert.deepEqual(getWorkspaceCache('school:courses'), [{ id: 'c1' }]);

  // Switching user wipes previous user's cache completely
  setWorkspaceCacheUser('user-b');
  assert.equal(getWorkspaceCache('school:courses'), undefined);

  setWorkspaceCacheUser(null);
  assert.equal(getWorkspaceCache('school:courses'), undefined);
});
