// Line icons drawn the same way everywhere (no emoji).
const PATHS = {
  keyboard: 'M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M18 10h.01M8 14h8', keys: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  sharp: 'M12 5C6 5 3 12 3 12s3 7 9 7 9-7 9-7-3-7-9-7zM12 9.5a2.5 2.5 0 1 0 0 5 2.5 2.5 0 0 0 0-5z', smooth: 'M13 3L5 14h6l-1 7 9-12h-6z',
  touch: 'M9 11V5a2 2 0 0 1 4 0v6l5 1.5-1.5 8h-8L4 15l2-2 3 2', pad: 'M4 5h16v14H4zM4 15h16M12 15v4',
  mouse: 'M12 3a6 6 0 0 1 6 6v6a6 6 0 0 1-12 0V9a6 6 0 0 1 6-6zM12 7v4', game: 'M7 8h10a4 4 0 0 1 4 4v2a3 3 0 0 1-5.500 1.600L14.500 14h-5l-1 1.600A3 3 0 0 1 3 14v-2a4 4 0 0 1 4-4zM7 10v3M5.500 11.500h3M16 11h.01M18 13h.01',
  full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', screen: 'M3 4h18v13H3zM8 21h8M12 17v4', menu: 'M4 6h16M4 12h16M4 18h16', close: 'M6 6l12 12M18 6L6 18',
  power: 'M12 3v9M6.300 6.800a8 8 0 1 0 11.400 0', link: 'M10 14l4-4M9 7l2-2a4 4 0 0 1 6 6l-2 2M15 17l-2 2a4 4 0 0 1-6-6l2-2',
  check: 'M5 12l5 5 9-10', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', key: 'M8 11a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM11 12l8-8M16 7l3 3', refresh: 'M20 11a8 8 0 1 0-2.300 6.300M20 4v7h-7',
  left: 'M19 12H5M11 6l-6 6 6 6', right: 'M5 12h14M13 6l6 6-6 6', up: 'M12 19V5M6 11l6-6 6 6', down: 'M12 5v14M6 13l6 6 6-6',
  sound: 'M4 9h4l5-4v14l-5-4H4zM16.500 8.500a5 5 0 0 1 0 7M19 6a9 9 0 0 1 0 12', muted: 'M4 9h4l5-4v14l-5-4H4zM16 9.500l5 5M21 9.500l-5 5',
  picture: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M15.500 9h.01', clip: 'M9 4h6v3H9zM9 5.500H5V21h14V5.500h-4M8 12h8M8 16h5', bolt: 'M9 3h9L12 10h6L7 21l3-8H6z',
  home: 'M4 11l8-7 8 7M6 10v10h12V10M10 20v-6h4v6', folder: 'M3 6h6l2 2h10v11H3z', camera: 'M4 8h4l2-3h4l2 3h4v11H4zM12 10.500a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
  play: 'M4 5l9 7-9 7zM16 5v14M20 5v14', next: 'M5 5l10 7-10 7zM18 5v14', previous: 'M19 5l-9 7 9 7zM6 5v14', quieter: 'M4 9h4l5-4v14l-5-4H4zM16 12h5', louder: 'M4 9h4l5-4v14l-5-4H4zM16 12h6M19 9v6',
  upload: 'M12 16V4M7 9l5-5 5 5M4 17v3h16v-3', download: 'M12 4v12M7 11l5 5 5-5M4 17v3h16v-3', lock: 'M6 11h12v9H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3', sleep: 'M19 14.500A8 8 0 1 1 9.500 5a6.500 6.500 0 0 0 9.500 9.500z',
  overview: 'M4 4h16v16H4zM8 8h8v8H8z', devices: 'M3 5h13v10H3zM7 19h5M9.500 15v4M18 9h3v11h-3z', activity: 'M3 12h4l3-8 4 16 3-8h4', sliders: 'M4 7h10M18 7h2M4 17h2M10 17h10M14 4v6h4V4zM6 14v6h4v-6z',
  logout: 'M10 4H4v16h6M16 8l4 4-4 4M20 12H9',
  pin: 'M9 4h6l-1 6 3 3H7l3-3zM12 13v7', more: 'M5 12h.01M12 12h.01M19 12h.01', apps: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  guide: 'M12 6c-2-1.500-5-2-8-1v13c3-1 6-.5 8 1 2-1.500 5-2 8-1V5c-3-1-6-.5-8 1zM12 6v13',
  signin: 'M14 4h6v16h-6M8 8l4 4-4 4M12 12H3',
};
function icon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ic');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name] || '');
  svg.append(path);
  return svg;
}
