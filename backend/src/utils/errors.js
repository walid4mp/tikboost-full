class AppError extends Error {
  constructor(message, statusCode = 400, code = 'APP_ERROR', errors) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.errors = errors;
  }

  /** Attach extra machine-readable data (returned as `data` by the error handler). */
  withData(data) {
    this.data = data;
    return this;
  }
}
module.exports = { AppError };
