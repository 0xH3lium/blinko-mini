export type ServiceErrorStatus = 400 | 404 | 409;

/** Domain error surfaced verbatim by the HTTP layer with its status code. */
export class ServiceError extends Error {
  constructor(message: string, public readonly status: ServiceErrorStatus = 400) {
    super(message);
    this.name = 'ServiceError';
  }
}
