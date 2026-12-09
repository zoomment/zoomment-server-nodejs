import { z } from 'zod';

const isHttpUrl = (value: string) => {
  try {
    const { protocol } = new URL(value);
    return protocol === 'http:' || protocol === 'https:';
  } catch {
    return false;
  }
};

// email/author are optional here: they are required for guests only (enforced in the controller)
export const commentSchema = z.object({
  email: z.string().email('Invalid email address').max(320, 'Email too long').optional(),
  author: z
    .string()
    .min(1, 'Author is required')
    .max(100, 'Author name too long')
    .optional(),
  body: z.string().min(1, 'Comment body is required').max(10000, 'Comment too long'),
  pageUrl: z
    .string('Invalid page URL')
    .max(2048, 'Page URL too long')
    .refine(isHttpUrl, 'Invalid page URL'),
  pageId: z.string().min(1, 'Page ID is required').max(2048, 'Page ID too long'),
  parentId: z.string('Invalid parentId').nullish()
});

export const authSchema = z.object({
  email: z.string().email('Invalid email address')
});

export const siteSchema = z.object({
  url: z.string().url('Invalid URL').max(2048, 'URL too long')
});

export const reactionSchema = z.object({
  pageId: z.string().min(1, 'Page ID is required'),
  reaction: z.string().min(1).max(20, 'Reaction too long')
});

export type CommentInput = z.infer<typeof commentSchema>;
export type AuthInput = z.infer<typeof authSchema>;
export type SiteInput = z.infer<typeof siteSchema>;
export type ReactionInput = z.infer<typeof reactionSchema>;
