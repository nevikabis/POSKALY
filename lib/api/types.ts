/**
 * The envelope every JSON route answers with (lib/api/response.ts), and the
 * paginated form of it. Shared with the browser (`lib/api/client.ts`), so
 * nothing server-side may be imported here.
 */

export interface ApiResponse<T = unknown> {
  success: boolean;
  data?: T;
  message?: string;
  error?: string;
  code?: string;
  errors?: Record<string, string[]>;
}

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface PaginatedResponse<T> {
  data: T[];
  pagination: Pagination;
  [extra: string]: unknown;
}
