export class Store {
  private items: string[] = [];

  save(item: string): number {
    this.items.push(item);
    return this.items.length;
  }
}
