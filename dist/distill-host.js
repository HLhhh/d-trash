export function compactionServices(ctx) {
    const runtime = ctx;
    return {
        resolveAgent: id => {
            const controller = runtime.get('sessionController');
            if (!controller)
                throw new Error('DSH sessionController is unavailable');
            return controller.resolveAgent(id);
        },
        compaction: { compactNow(agent, signal) {
                const engine = runtime.get('compaction');
                if (!engine)
                    throw new Error('DSH context compaction is unavailable');
                return engine.compactNow(agent, signal);
            } },
    };
}
/** Read metadata only. Never derive/serialize a transcript or append events. */
export function sessionReader(persistence, home) {
    return async (id, signal) => {
        const handle = await persistence().open(id, 'read', { signal });
        try {
            const { events } = await handle.read(undefined, undefined, { signal });
            signal.throwIfAborted();
            const title = [...events].reverse().find(event => event.type === 'session/title')?.data;
            return { id, title: title && typeof title === 'object' && 'title' in title && typeof title.title === 'string' ? title.title : id,
                createdAt: handle.header.createdAt, cwd: handle.header.cwd, protectedHome: await home(id) };
        }
        finally {
            await handle.close();
        }
    };
}
