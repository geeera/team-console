/**
 * On an answer to a signed-in person: an opaque id of who it was made for, the same on every answer to that person. The
 * console uses it only to tell whose state this browser holds. It grants nothing, and the api never reads it from a
 * request.
 */
export const READER_ID_HEADER = 'X-Console-Reader';
