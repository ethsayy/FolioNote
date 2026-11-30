import { z } from 'zod';

const canvasIdSchema = z.union([z.number().int(), z.string().min(1)]).transform((v) => String(v));
const optionalCanvasIdSchema = z
  .union([z.number().int(), z.string().min(1)])
  .transform((v) => String(v))
  .nullable()
  .optional();

export const canvasUserSelfSchema = z
  .object({
    id: canvasIdSchema,
    name: z.string().nullable().optional(),
    short_name: z.string().nullable().optional(),
    sortable_name: z.string().nullable().optional(),
  })
  .passthrough();

export const canvasCourseTermSchema = z
  .object({
    id: optionalCanvasIdSchema,
    name: z.string().nullable().optional(),
  })
  .passthrough();

export const canvasCourseSectionSchema = z
  .object({
    id: optionalCanvasIdSchema,
    name: z.string().nullable().optional(),
  })
  .passthrough();

export const canvasCourseSchema = z
  .object({
    id: canvasIdSchema,
    name: z.string().nullable().optional(),
    course_code: z.string().nullable().optional(),
    workflow_state: z.string().nullable().optional(),
    time_zone: z.string().nullable().optional(),
    course_color: z.string().nullable().optional(),
    image_download_url: z.string().nullable().optional(),
    syllabus_body: z.string().nullable().optional(),
    access_restricted_by_date: z.boolean().optional(),
    term: canvasCourseTermSchema.nullable().optional(),
    sections: z.array(canvasCourseSectionSchema).nullable().optional(),
  })
  .passthrough();

export const canvasCoursesResponseSchema = z.array(canvasCourseSchema);

export const canvasSubmissionSchema = z
  .object({
    id: optionalCanvasIdSchema,
    workflow_state: z.string().nullable().optional(),
    submitted_at: z.string().nullable().optional(),
    late: z.boolean().nullable().optional(),
    missing: z.boolean().nullable().optional(),
    excused: z.boolean().nullable().optional(),
  })
  .passthrough();

export const canvasAssignmentSchema = z
  .object({
    id: canvasIdSchema,
    course_id: optionalCanvasIdSchema,
    name: z.string().min(1),
    description: z.string().nullable().optional(),
    due_at: z.string().nullable().optional(),
    points_possible: z.number().nullable().optional(),
    submission_types: z.array(z.string()).nullable().optional(),
    is_quiz_assignment: z.boolean().nullable().optional(),
    html_url: z.string().nullable().optional(),
    published: z.boolean().nullable().optional(),
    locked_for_user: z.boolean().nullable().optional(),
    submission: canvasSubmissionSchema.nullable().optional(),
    discussion_topic: z.unknown().nullable().optional(),
    external_tool_tag_attributes: z
      .object({
        url: z.string().nullable().optional(),
      })
      .passthrough()
      .nullable()
      .optional(),
  })
  .passthrough();

export const canvasAssignmentsResponseSchema = z.array(canvasAssignmentSchema);

export const canvasModuleItemSchema = z
  .object({
    id: canvasIdSchema,
    module_id: optionalCanvasIdSchema,
    position: z.number().int().nullable().optional(),
    title: z.string().nullable().optional(),
    type: z.string().min(1),
    content_id: optionalCanvasIdSchema,
    html_url: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    page_url: z.string().nullable().optional(),
    external_url: z.string().nullable().optional(),
    published: z.boolean().nullable().optional(),
  })
  .passthrough();

export const canvasModuleItemsResponseSchema = z.array(canvasModuleItemSchema);

export const canvasModuleSchema = z
  .object({
    id: canvasIdSchema,
    name: z.string().min(1),
    position: z.number().int().nullable().optional(),
    state: z.string().nullable().optional(),
    workflow_state: z.string().nullable().optional(),
    published: z.boolean().nullable().optional(),
    items_count: z.number().int().nullable().optional(),
    items_url: z.string().nullable().optional(),
    items: z.array(canvasModuleItemSchema).nullable().optional(),
  })
  .passthrough();

export const canvasModulesResponseSchema = z.array(canvasModuleSchema);

export const canvasPageSchema = z
  .object({
    page_id: optionalCanvasIdSchema,
    url: z.string().min(1),
    title: z.string().min(1),
    body: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
    published: z.boolean().nullable().optional(),
    locked_for_user: z.boolean().nullable().optional(),
    html_url: z.string().nullable().optional(),
  })
  .passthrough();

export const canvasPagesResponseSchema = z.array(canvasPageSchema);

export const canvasFolderSchema = z
  .object({
    id: canvasIdSchema,
    name: z.string().nullable().optional(),
    full_name: z.string().nullable().optional(),
    parent_folder_id: optionalCanvasIdSchema,
  })
  .passthrough();

export const canvasFoldersResponseSchema = z.array(canvasFolderSchema);

export const canvasFileSchema = z
  .object({
    id: canvasIdSchema,
    folder_id: optionalCanvasIdSchema,
    display_name: z.string().nullable().optional(),
    filename: z.string().nullable().optional(),
    'content-type': z.string().nullable().optional(),
    content_type: z.string().nullable().optional(),
    size: z.number().int().nonnegative().nullable().optional(),
    url: z.string().nullable().optional(),
    locked: z.boolean().nullable().optional(),
    locked_for_user: z.boolean().nullable().optional(),
    hidden: z.boolean().nullable().optional(),
    hidden_for_user: z.boolean().nullable().optional(),
    lock_explanation: z.string().nullable().optional(),
    updated_at: z.string().nullable().optional(),
  })
  .passthrough();

export const canvasFilesResponseSchema = z.array(canvasFileSchema);

export const canvasAnnouncementSchema = z
  .object({
    id: canvasIdSchema,
    title: z.string().min(1),
    message: z.string().nullable().optional(),
    posted_at: z.string().nullable().optional(),
    created_at: z.string().nullable().optional(),
    html_url: z.string().nullable().optional(),
    url: z.string().nullable().optional(),
    context_code: z.string().nullable().optional(),
  })
  .passthrough();

export const canvasAnnouncementsResponseSchema = z.array(canvasAnnouncementSchema);

export type RawCanvasUserSelf = z.infer<typeof canvasUserSelfSchema>;
export type RawCanvasCourse = z.infer<typeof canvasCourseSchema>;
export type RawCanvasAssignment = z.infer<typeof canvasAssignmentSchema>;
export type RawCanvasModule = z.infer<typeof canvasModuleSchema>;
export type RawCanvasModuleItem = z.infer<typeof canvasModuleItemSchema>;
export type RawCanvasPage = z.infer<typeof canvasPageSchema>;
export type RawCanvasFolder = z.infer<typeof canvasFolderSchema>;
export type RawCanvasFile = z.infer<typeof canvasFileSchema>;
export type RawCanvasAnnouncement = z.infer<typeof canvasAnnouncementSchema>;
