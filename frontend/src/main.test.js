import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderRosterUI, isValidMatchResult, resolveHalUrl, transferCaptain, prewarmCloudServices } from './main.js';

describe('HATEOAS UI Contract Tests (ua.cdu.edu.fotius.fspm.valorant)', () => {
    beforeEach(() => {
        document.body.innerHTML = `
            <div id="auth-box"></div>
            <div id="user-select"></div>
            <div id="roster-header"></div>
            <div id="agents-grid"></div>
            <div id="hateoas-actions"></div>
        `;
    });

    it('GIVEN Roster response WITH _links.lock_in THEN renders Lock In button in DOM', () => {
        const mockRoster = {
            id: "r-101", mapName: "Ascent", status: "DRAFT", members: [],
            _links: { lock_in: { href: "/api/v1/rosters/r-101/lock", method: "POST" } }
        };
        renderRosterUI(mockRoster);
        const lockBtn = document.getElementById('lock-btn');
        expect(lockBtn).not.toBeNull();
        expect(lockBtn.textContent).toBe('LOCK IN ROSTER');
    });

    it("GIVEN null roster with reason 'unauthenticated' THEN shows Not Logged In prompt and pulses auth-box", () => {
        renderRosterUI(null, 'unauthenticated');
        const header = document.getElementById('roster-header');
        expect(header.textContent).toMatch(/Not Logged In/i);
        const gotoBtn = document.getElementById('goto-login-btn');
        expect(gotoBtn).not.toBeNull();
        expect(document.getElementById('auth-box').className).toMatch(/animate-pulse/);
    });

    it("GIVEN null roster with reason 'error' THEN clears any pulse and shows no login prompt", () => {
        renderRosterUI(null, 'error');
        const header = document.getElementById('roster-header');
        expect(header.innerHTML).toBe('');
        expect(document.getElementById('auth-box').className).not.toMatch(/animate-pulse/);
    });

    it('GIVEN authenticated roster THEN clears auth-box pulse left over from a prior prompt', () => {
        renderRosterUI(null, 'unauthenticated');
        expect(document.getElementById('auth-box').className).toMatch(/animate-pulse/);
        const mockRoster = {
            id: "r-101", mapName: "Ascent", status: "DRAFT", members: [],
            _links: {}
        };
        renderRosterUI(mockRoster);
        expect(document.getElementById('auth-box').className).not.toMatch(/animate-pulse/);
    });

    it('GIVEN ARCHIVED roster THEN renders UNARCHIVE ROSTER button', () => {
        const mockRoster = {
            id: "r-101", mapName: "Ascent", status: "ARCHIVED", members: [],
            _links: { unarchive: { href: "/api/v1/rosters/r-101/unarchive", method: "POST" } }
        };
        renderRosterUI(mockRoster);
        const unarchiveBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'UNARCHIVE ROSTER');
        expect(unarchiveBtn).not.toBeNull();
        expect(unarchiveBtn.className).toContain('bg-blue-600');
    });

    it('GIVEN DRAFT roster THEN does NOT render UNARCHIVE ROSTER button', () => {
        const mockRoster = {
            id: "r-101", mapName: "Ascent", status: "DRAFT", members: [],
            _links: {}
        };
        renderRosterUI(mockRoster);
        const unarchiveBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === 'UNARCHIVE ROSTER');
        expect(unarchiveBtn).toBeUndefined();
    });

    it('GIVEN empty DRAFT roster (members: []) THEN renders 5 EMPTY slot placeholders', () => {
        const mockRoster = {
            id: "r-101", mapName: "Ascent", status: "DRAFT", members: [],
            _links: { self: { href: "/api/v1/rosters/r-101", method: "GET" } }
        };
        renderRosterUI(mockRoster);
        const grid = document.getElementById('agents-grid');
        expect(grid.innerHTML).toContain('SLOT #1 EMPTY');
        expect(grid.innerHTML).toContain('SLOT #5 EMPTY');
    });

    it('GIVEN roster response with MISSING members field (malformed) THEN does not crash and renders empty slots', () => {
        const malformedRoster = {
            id: "r-101", mapName: "Ascent", status: "DRAFT",
            _links: { self: { href: "/api/v1/rosters/r-101", method: "GET" } }
        };
        expect(() => renderRosterUI(malformedRoster)).not.toThrow();
        expect(document.getElementById('agents-grid').innerHTML).toContain('SLOT #1 EMPTY');
    });
});

describe('Match submission result validation (no false success card)', () => {
    it('GIVEN a well-formed result THEN it is valid', () => {
        expect(isValidMatchResult({ matchId: 'm-1', deltaRR: 17, tierStatus: 'MAINTAINED' })).toBe(true);
    });

    it('GIVEN negative deltaRR THEN still valid', () => {
        expect(isValidMatchResult({ deltaRR: -12, tierStatus: 'DEMOTE' })).toBe(true);
    });

    it('GIVEN error body (no deltaRR/tierStatus) THEN invalid -> must NOT render green', () => {
        const errorBody = { _embedded: { errors: [{ message: 'Roster must be LOCKED' }] } };
        expect(isValidMatchResult(errorBody)).toBe(false);
    });

    it('GIVEN deltaRR missing or non-numeric THEN invalid', () => {
        expect(isValidMatchResult({ tierStatus: 'MAINTAINED' })).toBe(false);
        expect(isValidMatchResult({ deltaRR: 'not-a-number', tierStatus: 'MAINTAINED' })).toBe(false);
        expect(isValidMatchResult({ deltaRR: NaN, tierStatus: 'MAINTAINED' })).toBe(false);
    });

    it('GIVEN null/undefined body THEN invalid', () => {
        expect(isValidMatchResult(null)).toBe(false);
        expect(isValidMatchResult(undefined)).toBe(false);
        expect(isValidMatchResult({})).toBe(false);
    });
});

describe('resolveHalUrl (follow links, never rebuild routes)', () => {
    it('GIVEN an absolute cross-service href THEN used verbatim (frontend need not know the host)', () => {
        expect(resolveHalUrl('http://analytics.internal/api/v1/matches/submit'))
            .toBe('http://analytics.internal/api/v1/matches/submit');
        expect(resolveHalUrl('https://svc.gcp.example/submit'))
            .toBe('https://svc.gcp.example/submit');
    });

    it('GIVEN a service-relative href THEN prefixed with the roster service base', () => {
        const out = resolveHalUrl('/api/v1/rosters/r-101/lock');
        expect(out.endsWith('/api/v1/rosters/r-101/lock')).toBe(true);
        expect(out).not.toBe('/api/v1/rosters/r-101/lock'); // something was prefixed
    });
});

describe('HATEOAS Captain Transfer (PUT /rosters/{id}/captain)', () => {
    const draftRosterAsCaptain = {
        id: 'r-101',
        captainId: 'p-001',
        mapName: 'Ascent',
        status: 'DRAFT',
        members: [
            { slot: 1, playerId: 'p-001', playerTag: 'ProGamer#EUW', agentKey: 'jett', roleType: 'CAPTAIN' },
            { slot: 2, playerId: 'p-002', playerTag: 'Sniper#EUW', agentKey: 'omen', roleType: 'PLAYER' }
        ],
        _links: {
            self: { href: '/api/v1/rosters/r-101', method: 'GET' },
            transfer_captain: { href: '/api/v1/rosters/r-101/captain', method: 'PUT' },
            lock_in: { href: '/api/v1/rosters/r-101/lock', method: 'POST' }
        }
    };

    beforeEach(() => {
        document.body.innerHTML = `
            <div id="auth-box"></div>
            <div id="user-select"></div>
            <div id="roster-header"></div>
            <div id="agents-grid"></div>
            <div id="hateoas-actions"></div>
            <div id="match-result-card"></div>
        `;
        localStorage.setItem('jwt_token', 'jwt-token-for-ProGamer#EUW');
        localStorage.setItem('user_id', 'p-001');
    });

    afterEach(() => {
        vi.restoreAllMocks();
        localStorage.clear();
    });

    it('GIVEN _links.transfer_captain present THEN renders Make Captain only for non-captain members', () => {
        renderRosterUI(draftRosterAsCaptain);
        const buttons = Array.from(document.querySelectorAll('[data-action="transfer-captain"]'));
        expect(buttons).toHaveLength(1);
        expect(buttons[0].dataset.playerId).toBe('p-002');
    });

    it('GIVEN _links.transfer_captain absent THEN does NOT render Make Captain buttons (Pure View)', () => {
        const nonCaptainRoster = {
            ...draftRosterAsCaptain,
            _links: { self: { href: '/api/v1/rosters/r-101', method: 'GET' } }
        };
        renderRosterUI(nonCaptainRoster);
        expect(document.querySelectorAll('[data-action="transfer-captain"]')).toHaveLength(0);
    });

    it('GIVEN 200 OK THEN calls PUT _links.transfer_captain and performs Re-GET to refresh _links', async () => {
        renderRosterUI(draftRosterAsCaptain);

        const refreshedRosterAfterTransfer = {
            ...draftRosterAsCaptain,
            captainId: 'p-002',
            members: [
                { slot: 1, playerId: 'p-001', playerTag: 'ProGamer#EUW', agentKey: 'jett', roleType: 'PLAYER' },
                { slot: 2, playerId: 'p-002', playerTag: 'Sniper#EUW', agentKey: 'omen', roleType: 'CAPTAIN' }
            ],
            _links: {
                self: { href: '/api/v1/rosters/r-101', method: 'GET' }
            }
        };

        const fetchMock = vi.fn()
            .mockResolvedValueOnce({ ok: true, status: 200 })
            .mockResolvedValueOnce({
                ok: true,
                status: 200,
                json: async () => refreshedRosterAfterTransfer
            });
        vi.stubGlobal('fetch', fetchMock);

        const result = await transferCaptain('p-002');

        expect(result).toEqual({ ok: true, status: 200 });
        expect(fetchMock).toHaveBeenCalledTimes(2);

        const [putUrl, putOptions] = fetchMock.mock.calls[0];
        expect(putUrl).toContain('/api/v1/rosters/r-101/captain');
        expect(putOptions.method).toBe('PUT');
        expect(putOptions.headers['X-Player-Id']).toBe('p-001');
        expect(putOptions.headers['Authorization']).toBe('Bearer jwt-token-for-ProGamer#EUW');
        expect(JSON.parse(putOptions.body)).toEqual({ newCaptainId: 'p-002' });

        const [reGetUrl] = fetchMock.mock.calls[1];
        expect(reGetUrl).toContain('/api/v1/rosters/r-101');

        // Former captain must no longer see captain-only buttons after Re-GET
        expect(document.querySelectorAll('[data-action="transfer-captain"]')).toHaveLength(0);
        expect(document.getElementById('lock-btn')).toBeNull();
        expect(document.getElementById('match-result-card').textContent).toContain('Captain Transferred');
    });

    it('GIVEN 400 Bad Request THEN displays ErrorDto message and does NOT trigger Re-GET', async () => {
        renderRosterUI(draftRosterAsCaptain);

        const fetchMock = vi.fn().mockResolvedValueOnce({
            ok: false,
            status: 400,
            text: async () => JSON.stringify({
                code: 'SELF_CAPTAIN_TRANSFER',
                message: 'newCaptainId must differ from the current captain ID'
            })
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await transferCaptain('p-001');

        expect(result.ok).toBe(false);
        expect(result.status).toBe(400);
        expect(result.code).toBe('SELF_CAPTAIN_TRANSFER');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const cardText = document.getElementById('match-result-card').textContent;
        expect(cardText).toContain('Invalid Captain Transfer (400)');
        expect(cardText).toContain('newCaptainId must differ from the current captain ID');
    });

    it('GIVEN 403 Forbidden THEN displays access denied ErrorDto message', async () => {
        renderRosterUI(draftRosterAsCaptain);

        const fetchMock = vi.fn().mockResolvedValueOnce({
            ok: false,
            status: 403,
            text: async () => JSON.stringify({
                code: 'FORBIDDEN_NOT_CAPTAIN',
                message: 'Only roster captain (p-001) can perform this action'
            })
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await transferCaptain('p-002');

        expect(result.ok).toBe(false);
        expect(result.status).toBe(403);
        expect(result.code).toBe('FORBIDDEN_NOT_CAPTAIN');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const cardText = document.getElementById('match-result-card').textContent;
        expect(cardText).toContain('Captain Transfer Forbidden (403)');
        expect(cardText).toContain('Only roster captain (p-001) can perform this action');
    });

    it('GIVEN 409 Conflict (LOCKED / ARCHIVED) THEN displays state conflict ErrorDto message', async () => {
        renderRosterUI(draftRosterAsCaptain);

        const fetchMock = vi.fn().mockResolvedValueOnce({
            ok: false,
            status: 409,
            text: async () => JSON.stringify({
                code: 'ROSTER_NOT_IN_DRAFT',
                message: 'Cannot transfer captain when roster status is LOCKED'
            })
        });
        vi.stubGlobal('fetch', fetchMock);

        const result = await transferCaptain('p-002');

        expect(result.ok).toBe(false);
        expect(result.status).toBe(409);
        expect(result.code).toBe('ROSTER_NOT_IN_DRAFT');
        expect(fetchMock).toHaveBeenCalledTimes(1);
        const cardText = document.getElementById('match-result-card').textContent;
        expect(cardText).toContain('Roster State Conflict (409)');
        expect(cardText).toContain('Cannot transfer captain when roster status is LOCKED');
    });
});

describe('prewarmCloudServices (/api/v1/health)', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
        vi.resetModules();
    });

    it('calls /api/v1/health on both configured backend services', async () => {
        vi.stubEnv('VITE_ROSTER_SERVICE_URL', 'http://localhost:8080');
        vi.stubEnv('VITE_ANALYTICS_SERVICE_URL', 'http://localhost:8081');
        vi.resetModules();

        const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
        vi.stubGlobal('fetch', fetchMock);

        const { prewarmCloudServices: freshPrewarm } = await import('./main.js');
        freshPrewarm();

        expect(fetchMock).toHaveBeenCalledTimes(2);
        expect(fetchMock).toHaveBeenCalledWith('http://localhost:8080/api/v1/health');
        expect(fetchMock).toHaveBeenCalledWith('http://localhost:8081/api/v1/health');
    });
});
