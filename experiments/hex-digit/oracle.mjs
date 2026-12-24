// Independent of the spec and the candidates: turn the number into a character and ask a regular expression.
export default (c) => /^[0-9A-Fa-f]$/.test(String.fromCodePoint(c)) ? 1 : 0;
