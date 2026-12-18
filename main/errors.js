'use strict';

class AppError extends Error {
  constructor(code, message, extra = {}) {
    super(message || 'Внутренняя ошибка');
    this.name = 'AppError';
    this.code = code || 'internal_error';
    this.isAppError = true;
    if (extra && typeof extra === 'object') {
      for (const [key, value] of Object.entries(extra)) {
        if (value === undefined) continue;
        if (key === 'code' || key === 'message' || key === 'name' || key === 'isAppError') continue;
        this[key] = value;
      }
    }
  }
}

function appError(code, message, extra) {
  return new AppError(code, message, extra);
}

function toErrorPayload(err) {
  if (err && typeof err === 'object' && (err.isAppError === true || err.name === 'JiraError') && typeof err.code === 'string') {
    return {
      code: err.code,
      message: typeof err.message === 'string' && err.message ? err.message : 'Ошибка',
    };
  }
  const message = err && typeof err === 'object' && typeof err.message === 'string' && err.message
    ? err.message
    : String(err);
  return { code: 'internal_error', message };
}

module.exports = { AppError, appError, toErrorPayload };
