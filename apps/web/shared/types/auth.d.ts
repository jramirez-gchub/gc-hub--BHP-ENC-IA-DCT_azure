declare module '#auth-utils' {
  interface User {
    sub: string
    name: string
    email: string
    roles: string[]
  }

  interface UserSession {
    loggedInAt: number
  }

  interface SecureSessionData {
    /** Server session ID. Tokens live in Valkey under this ID, never in the cookie. */
    sid: string
  }
}

export {}
