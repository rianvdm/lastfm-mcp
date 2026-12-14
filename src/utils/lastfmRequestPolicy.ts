// ABOUTME: Per-call Last.fm request policy (request budget, wall-clock deadline, concurrency cap, short retries) in AsyncLocalStorage.
// ABOUTME: A tool call opts in with runWithRequestPolicy; LastfmClient sends through withPolicy, other waits use withinDeadline.
import { AsyncLocalStorage } from 'node:async_hooks'

import type { RetryOptions } from './retry'

/** Limits on the Last.fm requests one tool call makes, retries included. */
export interface RequestPolicy {
	/** HTTP attempts allowed across the whole call, each retry counting as one. */
	maxRequests: number
	/** Wall-clock milliseconds from runWithRequestPolicy after which requests in flight are aborted and no new one starts. */
	deadlineMs: number
	/** Requests allowed in flight at once; the rest wait in arrival order. */
	maxConcurrent: number
	/** Retries per request, replacing the client's default. */
	maxRetries: number
	/** Cap on any one retry delay, Retry-After included, replacing the client's default. */
	maxRetryDelayMs: number
}

/** The get_music_recommendations limits. `timeoutMs` becomes the policy's `deadlineMs`. */
export const RECOMMENDATION_POLICY: Omit<RequestPolicy, 'deadlineMs'> & { timeoutMs: number } = {
	maxRequests: 40,
	timeoutMs: 8000,
	maxConcurrent: 4,
	maxRetries: 1,
	maxRetryDelayMs: 2000,
}

/** The get_artist_history limits. `timeoutMs` becomes the policy's `deadlineMs`. */
export const ARTIST_HISTORY_POLICY: Omit<RequestPolicy, 'deadlineMs'> & { timeoutMs: number } = {
	maxRequests: 90,
	timeoutMs: 25000,
	maxConcurrent: 4,
	maxRetries: 1,
	maxRetryDelayMs: 2000,
}

/** Why a policy refused a request: budget spent, deadline passed, or Last.fm rate-limited an earlier request. */
export type RefusalReason = 'budget' | 'deadline' | 'rate_limited'

const REFUSAL_MESSAGES: Record<RefusalReason, string> = {
	budget: 'Last.fm request budget spent for this call',
	deadline: 'Last.fm request deadline passed for this call',
	rate_limited: 'Last.fm asked this call to back off, so it sends nothing more',
}

/**
 * Thrown in place of a Last.fm request the current policy refuses. The messages avoid the words fetchWithRetry treats as
 * transient ("timeout", "rate limit", "429", "network"), so a refused attempt is never retried.
 */
export class RequestBudgetExceeded extends Error {
	constructor(public readonly reason: RefusalReason) {
		super(REFUSAL_MESSAGES[reason])
		this.name = 'RequestBudgetExceeded'
	}
}

/** True for a Last.fm rate-limit failure: an HTTP 429 from fetchWithRetry or Last.fm's own error 29. */
export function isRateLimited(error: unknown): boolean {
	if (!(error instanceof Error)) return false
	return /^HTTP 429\b/.test(error.message) || /^Last\.fm API error 29\b/.test(error.message)
}

interface Waiter {
	/** Hands the waiter a slot already counted in `inFlight`. */
	resolve: () => void
	reject: (error: RequestBudgetExceeded) => void
}

interface PolicyState {
	policy: RequestPolicy
	/** Date.now() value at which the deadline passes. */
	deadline: number
	/** HTTP attempts charged so far. */
	used: number
	inFlight: number
	/** Sends waiting for a slot, oldest first. */
	waiters: Waiter[]
	/** Aborted when the deadline passes; every send gets its signal. */
	controller: AbortController
	/** Fires at the deadline; cleared once the call has finished and nothing holds or waits for a slot. */
	timer: ReturnType<typeof setTimeout> | undefined
	/** True once the function given to runWithRequestPolicy has settled. */
	finished: boolean
	/** True once a request failed rate-limited; every request after that is refused. */
	rateLimited: boolean
}

const currentPolicy = new AsyncLocalStorage<PolicyState>()

/**
 * Runs `fn` with `policy` governing every Last.fm request it makes, including after awaits. The deadline starts now and
 * is hard: when it passes, requests in flight are aborted and queued ones refused, all with reason 'deadline'. Once a
 * request fails rate-limited (see isRateLimited), queued and later requests, and retries, are refused with reason
 * 'rate_limited' without being sent. Concurrent calls each get their own budget, deadline and slots.
 */
export function runWithRequestPolicy<T>(policy: RequestPolicy, fn: () => Promise<T>): Promise<T> {
	const state: PolicyState = {
		policy,
		deadline: Date.now() + policy.deadlineMs,
		used: 0,
		inFlight: 0,
		waiters: [],
		controller: new AbortController(),
		timer: undefined,
		finished: false,
		rateLimited: false,
	}
	state.timer = setTimeout(() => expire(state), policy.deadlineMs)
	return currentPolicy.run(state, async () => {
		try {
			return await fn()
		} finally {
			state.finished = true
			clearTimerIfIdle(state)
		}
	})
}

/** Deadline reached: aborts every request in flight and refuses every queued one. */
function expire(state: PolicyState): void {
	state.timer = undefined
	state.controller.abort(new RequestBudgetExceeded('deadline'))
	for (const waiter of state.waiters.splice(0)) waiter.reject(new RequestBudgetExceeded('deadline'))
}

/** Last.fm rate-limited a request: refuses every queued request now and every later one, retries included. */
function stopForRateLimit(state: PolicyState): void {
	state.rateLimited = true
	for (const waiter of state.waiters.splice(0)) waiter.reject(new RequestBudgetExceeded('rate_limited'))
}

/** Stops the deadline timer once nothing it could cancel is left, so it doesn't outlive the call. */
function clearTimerIfIdle(state: PolicyState): void {
	if (state.finished && state.inFlight === 0 && state.waiters.length === 0 && state.timer !== undefined) {
		clearTimeout(state.timer)
		state.timer = undefined
	}
}

/** Throws if the call has passed its deadline, been rate-limited or spent its budget, without charging anything. */
function assertWithinLimits(state: PolicyState): void {
	if (state.controller.signal.aborted || Date.now() >= state.deadline) throw new RequestBudgetExceeded('deadline')
	if (state.rateLimited) throw new RequestBudgetExceeded('rate_limited')
	if (state.used >= state.policy.maxRequests) throw new RequestBudgetExceeded('budget')
}

async function acquireSlot(state: PolicyState): Promise<void> {
	if (state.inFlight < state.policy.maxConcurrent) {
		state.inFlight++
		return
	}
	await new Promise<void>((resolve, reject) => state.waiters.push({ resolve, reject }))
}

function releaseSlot(state: PolicyState): void {
	const next = state.waiters.shift()
	if (next) next.resolve()
	else state.inFlight--
	clearTimerIfIdle(state)
}

/**
 * Settles with `work`, or rejects with the signal's reason as soon as `signal` aborts, whichever comes first. Removes its
 * listener either way, so a long-lived policy signal doesn't collect one per request.
 */
async function untilAborted<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
	let onAbort: (() => void) | undefined
	const aborted = new Promise<never>((_resolve, reject) => {
		onAbort = () => reject(signal.reason)
		signal.addEventListener('abort', onAbort, { once: true })
	})
	try {
		return await Promise.race([work, aborted])
	} finally {
		if (onAbort) signal.removeEventListener('abort', onAbort)
	}
}

/**
 * Settles with `work`, or rejects with RequestBudgetExceeded('deadline') once the current policy's deadline passes,
 * whichever comes first. For work the deadline can't cancel itself, such as KV reads and writes or a cached lookup
 * another caller started, so a call can stop waiting on it and keep what it already has. The work itself carries on.
 * Outside a policy it returns `work` unchanged.
 */
export function withinDeadline<T>(work: Promise<T>): Promise<T> {
	const state = currentPolicy.getStore()
	if (!state) return work
	if (state.controller.signal.aborted || Date.now() >= state.deadline) {
		// Nothing waits on the abandoned work, so keep its rejection from going unhandled
		work.catch(() => {})
		return Promise.reject(new RequestBudgetExceeded('deadline'))
	}
	return untilAborted(state.controller.signal, work)
}

/**
 * Sends one Last.fm request under the current policy; for LastfmClient only. Outside a policy it calls `send({})` with
 * no signal, so the client's own retry options apply unchanged. Inside one it waits for a concurrency slot, refuses
 * with RequestBudgetExceeded once the budget or deadline is spent, and hands `send` retry overrides whose `onAttempt`
 * charges every attempt, retries included, against the budget. `send` also gets the policy's abort signal to pass to
 * fetch; at the deadline withPolicy rejects with reason 'deadline' whether or not `send` honours it. `send` must
 * reject with its final error, Last.fm's error 29 included, so a rate limit stops the call before the slot passes on.
 */
export async function withPolicy<T>(send: (retry: Partial<RetryOptions>, signal?: AbortSignal) => Promise<T>): Promise<T> {
	const state = currentPolicy.getStore()
	if (!state) return send({})

	assertWithinLimits(state)
	await acquireSlot(state)
	try {
		// A send that waited for its slot may wake after the deadline
		assertWithinLimits(state)
		const { signal } = state.controller
		const work = send(
			{
				maxRetries: state.policy.maxRetries,
				maxDelayMs: state.policy.maxRetryDelayMs,
				onAttempt: () => {
					assertWithinLimits(state)
					state.used++
				},
			},
			signal,
		)
		return await untilAborted(signal, work)
	} catch (error) {
		// Stop before the slot is released, so no queued request wakes into it
		if (isRateLimited(error)) stopForRateLimit(state)
		throw error
	} finally {
		releaseSlot(state)
	}
}
