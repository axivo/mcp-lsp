import { greet } from './greet.js';

export const fixture = 'fixture';

export function welcome(name: string): string {
  return greet(name);
}
