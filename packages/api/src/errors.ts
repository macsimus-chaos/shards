import type { ContentfulStatusCode } from "hono/utils/http-status";

/** An expected failure, sent to the client as { error: { code, message } }. */
export class ApiError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: string;

  constructor(status: ContentfulStatusCode, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

/** Also for things the viewer may not see, so we never confirm they exist. */
export const notFound = () => new ApiError(404, "not-found", "Not found");
export const signInRequired = () => new ApiError(401, "sign-in-required", "Sign in to do this");
export const notTheAuthor = () => new ApiError(403, "not-the-author", "Only the author can do this");
