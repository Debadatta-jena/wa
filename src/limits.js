// Admission control for the API process.
//
// better-sqlite3 is synchronous, so when the process is saturated every extra
// request makes the queue longer, not faster. Shedding load at the door (503 +
// Retry-After) keeps health checks and in-flight requests responsive instead of
// timing out everything at once. Health and metrics stay reachable so an
// orchestrator does not kill an instance that is merely busy.
export function createLoadShed({ limit = 400, skip = () => false } = {}) {
  const max = Number.isInteger(limit) && limit > 0 ? limit : 400;
  let inflight = 0;

  const middleware = (req, res, next) => {
    if (skip(req)) return next();
    if (inflight >= max) {
      res.setHeader('Retry-After', '1');
      res.setHeader('Cache-Control', 'no-store');
      return res.status(503).json({ error: 'server busy, please retry' });
    }

    inflight += 1;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      inflight -= 1;
    };
    res.on('finish', release);
    res.on('close', release);
    return next();
  };

  Object.defineProperty(middleware, 'inflight', { get: () => inflight });
  Object.defineProperty(middleware, 'limit', { value: max });
  return middleware;
}
