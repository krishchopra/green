// Market time. Everything about "today" is judged in New York, whatever the server's clock says.
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', hourCycle: 'h23', weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });

export function ny(t) {
  const p = Object.fromEntries(fmt.formatToParts(new Date(t)).map(x => [x.type, x.value]));
  const mins = +p.hour * 60 + +p.minute, weekend = p.weekday === 'Sat' || p.weekday === 'Sun';
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: p.weekday, weekend, mins, time: `${p.hour}:${p.minute}`, open: !weekend && mins >= 570 && mins < 960 }; // doesn't know holidays
}
export const DAY = 864e5, WEEK = 7 * DAY;
