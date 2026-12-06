declare global {
  namespace App {
    interface Locals {
      /** GitHub login of the session; null while the UI login is off. */
      user: string | null;
    }
  }
}

export {};
