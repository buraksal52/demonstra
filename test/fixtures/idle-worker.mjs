// Test double for the job process: never finishes, so lifecycle behaviour can be tested.
process.on('message', () => { process.send({ kind: 'event', type: 'stage', payload: { stage: 'loading' } }); setInterval(() => {}, 1000); });
