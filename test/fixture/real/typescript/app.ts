import { Store } from './store.js';

export function run(): number {
  const store = new Store();
  return store.save('first');
}
