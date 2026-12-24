// Independent of the specs and the candidates: read the bytes as text and ask a regular expression for pairs of hex digits.
export default (bytes) => /^(?:[0-9A-Fa-f]{2})*$/.test(bytes.toString("latin1")) ? 1 : 0;
