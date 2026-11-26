/** An expected, user-facing problem (bad input, disabled account, limit reached). Logged as a warning, not an error. */
export class UserError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'UserError'
  }
}
