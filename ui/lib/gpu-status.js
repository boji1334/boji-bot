const statusPath = '/amb/api/gpu/status';

// A few standalone installations serve the sampler on a separate port.
// Consult that setting only when this origin has no GPU route.
export function gpuStatusReader() {
  let endpoint = location.origin;
  async function fetchStatus(origin, signal) {
    const response = await fetch(origin + statusPath, {credentials: 'include', cache: 'no-store', signal});
    if ([404, 405, 501].includes(response.status) ||
        (response.ok && response.headers.get('content-type')?.includes('text/html'))) return null;
    if (!response.ok) throw new Error('GPU status ' + response.status);
    const data = await response.json();
    if (!Array.isArray(data.history) || (data.snapshot && !Array.isArray(data.snapshot.gpus))) {
      throw new Error('Invalid GPU status');
    }
    return data;
  }
  return async signal => {
    try {
      const data = await fetchStatus(endpoint, signal);
      if (data) return data;
      if (endpoint === location.origin) {
        const config = await fetch('/amb/static/assets/gpu-endpoint.json', {cache: 'no-store', signal});
        if (config.ok) {
          const port = Number((await config.json()).port);
          if (Number.isInteger(port) && port > 0 && port <= 65535) {
            const alternate = new URL(location.origin);
            alternate.port = String(port);
            if (alternate.origin !== location.origin) {
              const value = await fetchStatus(alternate.origin, signal);
              if (value) {
                endpoint = alternate.origin;
                return value;
              }
            }
          }
        }
      }
      throw new Error('GPU status route unavailable');
    } catch (error) {
      endpoint = location.origin;
      throw error;
    }
  };
}
