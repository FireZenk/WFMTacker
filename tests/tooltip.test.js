const { place } = require('../tooltip');

const view = { width: 800, height: 600 };
const tip  = { width: 200, height: 40 };
const box  = (left, top, width = 60, height = 20) => ({ left, top, width, height, bottom: top + height });

test('sits centered above the element when there is room', () => {
  expect(place(box(400, 300), tip, view)).toEqual({ left: 330, top: 253 });
});

test('goes below an element at the top of the window', () => {
  expect(place(box(400, 10), tip, view).top).toBe(37);
});

test('stays inside the window at the left and right edges', () => {
  expect(place(box(0, 300), tip, view).left).toBe(6);
  expect(place(box(740, 300), tip, view).left).toBe(594);
});
