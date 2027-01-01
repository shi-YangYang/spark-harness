// The browser and the relay use the same fixed boundaries for resumable version files.
export const UPLOAD_PART_BYTES = 2 * 1024 * 1024

export type UploadStatus<T> = { id: string; offset: number } & (
  | { state: 'uploading' | 'writing' | 'processing' }
  | { state: 'done'; result: T }
)
