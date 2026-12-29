// Says when a turn waits for the model server to load another model (S-30). oMLX loads a model
// on its first request and does not report which one it holds, so the engine remembers which
// model answered last: a turn on another one starts with { type: "loading", label } and the
// first word from the model ends it with { type: "loading", label: null }.

const ANSWERED = new Set(["text", "thinking", "tool", "approval"]);

export function createLoading() {
  let last = null; // the model that answered last; at first, the server's default is loaded

  return {
    // Wraps a turn's emit. Call done() when the turn ends, answered or not.
    begin({ model, label, defaultModel }, emit) {
      let waiting = model !== (last ?? defaultModel);
      if (waiting) emit({ type: "loading", label });
      const end = () => {
        if (!waiting) return;
        waiting = false;
        emit({ type: "loading", label: null });
      };
      const wrapped = (event) => {
        if (ANSWERED.has(event.type)) {
          last = model;
          end();
        }
        emit(event);
      };
      wrapped.done = end;
      return wrapped;
    },
  };
}
