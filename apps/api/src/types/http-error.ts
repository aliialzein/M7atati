export class HttpError extends Error {
  statusCode: number;
  // Explicit, developer-authored service-unavailability copy only. Provider
  // messages and ordinary unexpected errors must never become public responses.
  publicMessage?: string;

  constructor(
    message: string,
    statusCode: number,
    options?: ErrorOptions & { publicMessage?: string },
  ) {
    super(message, options);
    this.name = 'HttpError';
    this.statusCode = statusCode;
    this.publicMessage = options?.publicMessage;
  }
}
