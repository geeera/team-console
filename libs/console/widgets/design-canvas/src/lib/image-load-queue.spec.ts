import { IMAGE_LOAD_LIMIT, ImageLoadQueue } from './image-load-queue';

describe('ImageLoadQueue', () => {
  it(`starts at most ${IMAGE_LOAD_LIMIT} loads at once and the next one as soon as a place is free`, () => {
    const queue = new ImageLoadQueue();
    const started: number[] = [];
    const tickets = Array.from({ length: 9 }, (_, index) => queue.request(() => started.push(index)));

    expect(started).toEqual([0, 1, 2, 3, 4, 5]);

    tickets[2]?.release();
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6]);

    tickets[0]?.release();
    tickets[1]?.release();
    expect(started).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('never starts a load released while it waits, and gives its turn to the next', () => {
    const queue = new ImageLoadQueue(1);
    const started: string[] = [];
    const first = queue.request(() => started.push('a'));
    const gone = queue.request(() => started.push('b'));
    queue.request(() => started.push('c'));

    gone.release();
    first.release();

    expect(started).toEqual(['a', 'c']);
  });

  it('frees a place once however often a ticket is released', () => {
    const queue = new ImageLoadQueue(1);
    const started: string[] = [];
    const first = queue.request(() => started.push('a'));
    queue.request(() => started.push('b'));
    const third = queue.request(() => started.push('c'));

    first.release();
    first.release();

    expect(started).toEqual(['a', 'b']);
    third.release();
    expect(started).toEqual(['a', 'b']);
  });
});
