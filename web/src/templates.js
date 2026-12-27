const column = (x, y, title, color, notes) => [
  { type: 'frame', x, y, w: 360, h: 520, text: title, z: 1 },
  ...notes.map((text, i) => ({ type: 'sticky', x: x + 20, y: y + 50 + i * 150, w: 320, h: 130, text, color })),
]

export const TEMPLATES = {
  Retro: (x, y) => [
    ...column(x, y, 'Went well', '#bbf7d0', ['Add what worked']),
    ...column(x + 400, y, 'To improve', '#fecaca', ['Add what hurt']),
    ...column(x + 800, y, 'Actions', '#bfdbfe', ['Add an action and owner']),
  ],
  'User journey': (x, y) =>
    ['Discover', 'Sign up', 'First use', 'Return'].flatMap((stage, i) =>
      column(x + i * 400, y, stage, '#fde68a', ['User does…', 'User feels…', 'Opportunity…'])),
}
