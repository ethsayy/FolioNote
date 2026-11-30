import type {
  UpsertAnnouncementInput,
  UpsertAssignmentInput,
  UpsertCourseInput,
  UpsertExternalLinkInput,
  UpsertFileInput,
  UpsertModuleInput,
  UpsertModuleItemInput,
  UpsertPageInput,
} from '../../db/schoolRepo.ts';

export interface ConnectionCheck {
  ok: true;
  institutionOrigin: string;
  providerUserId: string;
  displayName: string | null;
}

export type LmsCourse = UpsertCourseInput;
export type LmsAssignment = UpsertAssignmentInput;
export type LmsModuleItem = UpsertModuleItemInput;

export interface LmsModule extends UpsertModuleInput {
  items: LmsModuleItem[];
}

export type LmsPage = UpsertPageInput;
export type LmsFile = UpsertFileInput;

export interface LmsSyllabus {
  courseCanvasId: string;
  syllabusHtmlSanitized: string | null;
  sourceUrl: string | null;
}

export type LmsAnnouncement = UpsertAnnouncementInput;
export type LmsExternalLink = UpsertExternalLinkInput;

export interface LmsDownloadedFile {
  canvasId: string;
  courseCanvasId: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
  data: Buffer;
}
