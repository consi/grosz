package scheduler

// Charger commands go through the myenergi cloud and answer in seconds, at
// times only after the 30 s timeout. None of them may hold up the scheduler
// loop, a mode switch or an HTTP request: runOp sends the command on its own
// goroutine and hands the outcome to done, under controlMu so it can update
// control state, then pokes the loop so the next pass sees the new state.
//
// Tests leave async off: commands then run inline and done is called by the
// caller's goroutine (which already holds controlMu when it is a control
// pass), so assertions can follow the call directly.
func (s *Scheduler) runOp(call func() error, done func(error)) {
	if !s.async {
		done(call())
		return
	}
	s.opWG.Add(1)
	go func() {
		defer s.opWG.Done()
		err := call()
		s.controlMu.Lock()
		done(err)
		s.controlMu.Unlock()
		s.Poke()
	}()
}
