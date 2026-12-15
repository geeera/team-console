import {
  clampTime,
  isClockTime,
  minutesOf,
  parseTypedTime,
  shiftTime,
  timeOfMinutes,
  timeProblemOf,
} from './time-math';

const OPEN = { min: null, max: null };
const OFFICE = { min: '09:00', max: '18:00' };

describe('parseTypedTime', () => {
  it.each([
    ['9', '09:00'],
    ['09', '09:00'],
    ['9:5', '09:05'],
    ['9.30', '09:30'],
    ['9,30', '09:30'],
    ['9 30', '09:30'],
    ['930', '09:30'],
    ['0930', '09:30'],
    ['09:30', '09:30'],
    ['9ч30', '09:30'],
    ['23:59', '23:59'],
    ['0', '00:00'],
  ])('reads %j as %s', (text, time) => {
    expect(parseTypedTime(text)).toBe(time);
  });

  it.each(['', '24:00', '9:60', '25', '12345', '9:30:15', 'noon', '1:2:3'])('refuses %j', (text) => {
    expect(parseTypedTime(text)).toBeNull();
  });
});

describe('clock arithmetic', () => {
  it('converts both ways and wraps around the day', () => {
    expect(isClockTime('09:30')).toBe(true);
    expect(isClockTime('9:30')).toBe(false);
    expect(minutesOf('01:30')).toBe(90);
    expect(minutesOf('1:30')).toBeNull();
    expect(timeOfMinutes(90)).toBe('01:30');
    expect(timeOfMinutes(24 * 60)).toBe('00:00');
    expect(timeOfMinutes(-5)).toBe('23:55');
  });

  it('clamps into bounds', () => {
    expect(clampTime('08:00', OFFICE)).toBe('09:00');
    expect(clampTime('19:00', OFFICE)).toBe('18:00');
    expect(clampTime('12:00', OFFICE)).toBe('12:00');
  });
});

describe('shiftTime', () => {
  it('moves by the step and lands an off-grid time on the next grid line first', () => {
    expect(shiftTime('09:00', 1, 5, OPEN)).toBe('09:05');
    expect(shiftTime('09:00', -1, 5, OPEN)).toBe('08:55');
    expect(shiftTime('09:03', 1, 5, OPEN)).toBe('09:05');
    expect(shiftTime('09:03', -1, 5, OPEN)).toBe('09:00');
  });

  it('wraps around the clock without bounds and stops at them with bounds', () => {
    expect(shiftTime('23:55', 1, 5, OPEN)).toBe('00:00');
    expect(shiftTime('00:00', -1, 5, OPEN)).toBe('23:55');
    expect(shiftTime('18:00', 1, 5, OFFICE)).toBe('18:00');
    expect(shiftTime('09:00', -1, 5, OFFICE)).toBe('09:00');
  });

  it('starts an empty field at min going up and at max going down', () => {
    expect(shiftTime(null, 1, 5, OFFICE)).toBe('09:00');
    expect(shiftTime(null, -1, 5, OFFICE)).toBe('18:00');
    expect(shiftTime(null, 1, 5, OPEN)).toBe('00:00');
    expect(shiftTime(null, -1, 5, OPEN)).toBe('23:59');
  });
});

describe('timeProblemOf', () => {
  it('names the bound a time crosses', () => {
    expect(timeProblemOf('08:59', OFFICE)).toBe('min');
    expect(timeProblemOf('18:01', OFFICE)).toBe('max');
    expect(timeProblemOf('12:00', OFFICE)).toBeNull();
    expect(timeProblemOf('noon', OFFICE)).toBe('invalid');
  });
});
