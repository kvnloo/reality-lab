// Independent of the spec and the candidates: strip the zero characters and see whether anything is left.
export default (bytes) => bytes.toString("latin1").replaceAll("\0", "") === "" ? 1 : 0;
