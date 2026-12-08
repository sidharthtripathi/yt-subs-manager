export class AppError extends Error {
  public readonly code: string;
  public readonly statusCode: number;

  constructor(message: string, code: string, statusCode = 500) {
    super(message);
    this.name = this.constructor.name;
    this.code = code;
    this.statusCode = statusCode;
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = "Unauthorized workspace session") {
    super(message, "UNAUTHORIZED", 401);
  }
}

export class ValidationError extends AppError {
  constructor(message: string) {
    super(message, "VALIDATION_ERROR", 400);
  }
}

export class DuplicateAccountError extends AppError {
  constructor(message = "This Google account is already connected to the other slot.") {
    super(message, "DUPLICATE_ACCOUNT", 409);
  }
}

export class ChannelUninitializedError extends AppError {
  constructor(
    message = "This Google account does not have a YouTube channel yet. Open YouTube once, click Create Channel, then click Retry."
  ) {
    super(message, "CHANNEL_UNINITIALIZED", 422);
  }
}

export class AccountRevokedError extends AppError {
  constructor(message = "Google OAuth access was revoked or expired.") {
    super(message, "ACCOUNT_REVOKED", 401);
  }
}

export class DuplicateSubscriptionError extends AppError {
  constructor(message = "Target account is already subscribed to this channel.") {
    super(message, "SUBSCRIPTION_DUPLICATE", 409);
  }
}

export class SubscriptionNotFoundError extends AppError {
  constructor(message = "Subscription no longer exists on source account.") {
    super(message, "SUBSCRIPTION_NOT_FOUND", 404);
  }
}

export class QuotaExceededError extends AppError {
  public readonly resumeAfter: Date;

  constructor(resumeAfter: Date, message = "YouTube API daily project quota exceeded.") {
    super(message, "QUOTA_EXCEEDED", 429);
    this.resumeAfter = resumeAfter;
  }
}

export class AccountRateLimitError extends AppError {
  public readonly resumeAfter: Date;

  constructor(
    resumeAfter: Date,
    message = "Daily per-account subscription limit (70/24h safety cap) reached."
  ) {
    super(message, "ACCOUNT_RATE_LIMIT", 429);
    this.resumeAfter = resumeAfter;
  }
}

export class UnrecoverableYouTubeError extends AppError {
  constructor(message: string) {
    super(message, "YOUTUBE_UNRECOVERABLE", 400);
  }
}
