export type ErrorCode = string;

/** 领域错误：携带 HTTP 状态码与稳定的机器可读 code。 */
export class AppError extends Error {
  readonly statusCode: number;
  readonly code: ErrorCode;
  readonly details?: unknown;

  constructor(statusCode: number, code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const badRequest = (code: ErrorCode, message: string, details?: unknown): AppError =>
  new AppError(400, code, message, details);
export const unauthorized = (code = 'unauthorized', message = '未认证或凭证无效'): AppError =>
  new AppError(401, code, message);
export const forbidden = (code: ErrorCode, message: string, details?: unknown): AppError =>
  new AppError(403, code, message, details);
export const notFound = (code: ErrorCode, message: string, details?: unknown): AppError =>
  new AppError(404, code, message, details);
export const conflict = (code: ErrorCode, message: string, details?: unknown): AppError =>
  new AppError(409, code, message, details);
export const unprocessable = (code: ErrorCode, message: string, details?: unknown): AppError =>
  new AppError(422, code, message, details);
export const tooMany = (code: ErrorCode, message: string, details?: unknown): AppError =>
  new AppError(429, code, message, details);
