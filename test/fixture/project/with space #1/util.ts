import { greet } from '../greet.js';

export function shout(name: string): string {
  return greet(name).toUpperCase();
}

export function welcome(): string {
  return 'Welcome';
}
