/** Shared lifetime for the single native loopback media server. */
export type MediaServerLeaseHost = {
  startServer(): Promise<{port: number}>;
  stopServer(): Promise<void>;
};

type State = {
  users: Set<symbol>;
  port?: number;
  operation: Promise<void>;
};

const states = new WeakMap<object, State>();

function stateFor(server: MediaServerLeaseHost): State {
  let state = states.get(server as object);
  if (!state) {
    state = {users: new Set(), operation: Promise.resolve()};
    states.set(server as object, state);
  }
  return state;
}

function serialize<T>(state: State, action: () => Promise<T>): Promise<T> {
  const result = state.operation.then(action);
  state.operation = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

export async function acquireMediaServerLease(
  server: MediaServerLeaseHost,
): Promise<{port: number; release: () => Promise<void>}> {
  const state = stateFor(server);
  const token = Symbol("media-server-user");
  state.users.add(token);

  let port: number;
  try {
    port = await serialize(state, async () => {
      if (state.port === undefined) {
        state.port = (await server.startServer()).port;
      }
      return state.port;
    });
  } catch (error) {
    state.users.delete(token);
    throw error;
  }

  let released = false;
  return {
    port,
    release: async () => {
      if (released) return;
      released = true;
      state.users.delete(token);
      await serialize(state, async () => {
        if (state.users.size === 0 && state.port !== undefined) {
          state.port = undefined;
          await server.stopServer();
        }
      });
    },
  };
}
