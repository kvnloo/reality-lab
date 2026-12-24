// Independent of the specs and the candidates: split the path at its slashes and look for a part that is exactly "..".
export default (bytes) => bytes.toString("latin1").split("/").includes("..") ? 1 : 0;
