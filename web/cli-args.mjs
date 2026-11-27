export function arg(name, dflt, argv = process.argv) {
  const i = argv.indexOf('--' + name);
  return i > 0 && argv[i + 1] ? argv[i + 1] : dflt;
}
