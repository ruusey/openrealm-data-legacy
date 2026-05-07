(function () {
    'use strict';

    var TOKEN_KEY = 'openrealm.sysadmin.token';
    var SECTION = 'accounts';
    var SELECTED_ACCOUNT = null;
    var AUDIT_TIMER = null;

    function $(sel, root) { return (root || document).querySelector(sel); }
    function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

    function token() { return sessionStorage.getItem(TOKEN_KEY); }
    function setToken(t) { if (t) sessionStorage.setItem(TOKEN_KEY, t); else sessionStorage.removeItem(TOKEN_KEY); }

    function api(method, path, body) {
        var headers = { 'Content-Type': 'application/json' };
        var t = token();
        if (t) headers['Authorization'] = t;
        return fetch(path, {
            method: method,
            headers: headers,
            body: body ? JSON.stringify(body) : undefined
        }).then(function (r) {
            return r.text().then(function (txt) {
                var data = null;
                try { data = txt ? JSON.parse(txt) : null; } catch (e) { data = txt; }
                if (!r.ok) {
                    var msg = (data && data.message) ? (data.message + ': ' + (data.reason || '')) : ('HTTP ' + r.status);
                    var err = new Error(msg);
                    err.status = r.status;
                    err.data = data;
                    throw err;
                }
                return data;
            });
        });
    }

    function toast(msg, isError) {
        var el = $('#toast');
        el.textContent = msg;
        el.className = 'toast' + (isError ? ' error' : '');
        setTimeout(function () { el.classList.add('hidden'); }, 4000);
    }

    function escapeHtml(s) {
        if (s == null) return '';
        return String(s)
            .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
    }

    function fmtTime(iso) {
        if (!iso) return '';
        try { return new Date(iso).toLocaleString(); } catch (e) { return iso; }
    }

    function fmtRemaining(secs) {
        if (secs == null) return '';
        if (secs < 60) return secs + 's';
        if (secs < 3600) return Math.round(secs / 60) + 'm';
        if (secs < 86400) return (secs / 3600).toFixed(1) + 'h';
        return (secs / 86400).toFixed(1) + 'd';
    }

    // --- LOGIN -----------------------------------------------------------

    function doLogin() {
        var email = $('#login-email').value.trim();
        var pw = $('#login-password').value;
        var err = $('#login-error');
        err.classList.add('hidden');
        if (!email || !pw) { err.textContent = 'Email and password required.'; err.classList.remove('hidden'); return; }
        api('POST', '/admin/account/login', { email: email, password: pw })
            .then(function (resp) {
                if (!resp || !resp.token) throw new Error('Login response missing token');
                setToken(resp.token);
                return api('GET', '/admin/sys/whoami');
            })
            .then(function (acct) {
                if (!acct || !acct.accountProvisions || acct.accountProvisions.indexOf('OPENREALM_SYS_ADMIN') < 0) {
                    setToken(null);
                    throw new Error('Access denied — sysadmin provision required.');
                }
                showApp(acct);
            })
            .catch(function (e) {
                setToken(null);
                err.textContent = e.message || 'Login failed.';
                err.classList.remove('hidden');
            });
    }

    function showApp(acct) {
        $('#login-view').classList.add('hidden');
        $('#app-view').classList.remove('hidden');
        $('#who-name').textContent = acct.accountName || 'sysadmin';
        $('#who-email').textContent = acct.email || '';
        switchSection('accounts');
    }

    function logout() {
        setToken(null);
        SELECTED_ACCOUNT = null;
        if (AUDIT_TIMER) { clearInterval(AUDIT_TIMER); AUDIT_TIMER = null; }
        $('#app-view').classList.add('hidden');
        $('#login-view').classList.remove('hidden');
    }

    // --- SECTION SWITCH --------------------------------------------------

    function switchSection(name) {
        SECTION = name;
        $$('.nav-item').forEach(function (b) { b.classList.toggle('active', b.dataset.section === name); });
        $$('.section').forEach(function (s) { s.classList.toggle('active', s.id === 'section-' + name); });
        if (AUDIT_TIMER) { clearInterval(AUDIT_TIMER); AUDIT_TIMER = null; }
        if (name === 'bans') refreshBans();
        if (name === 'audit') {
            refreshAudit();
            if ($('#audit-auto').checked) AUDIT_TIMER = setInterval(refreshAudit, 5000);
        }
    }

    // --- ACCOUNTS --------------------------------------------------------

    function searchAccounts() {
        var q = $('#account-search').value.trim();
        api('GET', '/admin/sys/accounts/search?q=' + encodeURIComponent(q) + '&limit=100')
            .then(renderAccountTable)
            .catch(function (e) { toast(e.message, true); });
    }

    function renderAccountTable(rows) {
        var tbody = $('#accounts-table tbody');
        tbody.innerHTML = '';
        if (!rows || !rows.length) {
            tbody.innerHTML = '<tr><td colspan="4" class="muted">No accounts found.</td></tr>';
            return;
        }
        rows.forEach(function (a) {
            var tr = document.createElement('tr');
            tr.dataset.guid = a.accountGuid;
            tr.innerHTML = '<td>' + escapeHtml(a.email) + '</td>' +
                '<td>' + escapeHtml(a.accountName) + '</td>' +
                '<td class="nowrap">' + escapeHtml(a.accountGuid) + '</td>' +
                '<td>' + (a.accountProvisions || []).map(function (p) { return '<span class="tag">' + escapeHtml(p) + '</span>'; }).join('') + '</td>';
            tr.addEventListener('click', function () { selectAccount(a.accountGuid, tr); });
            tbody.appendChild(tr);
        });
    }

    function selectAccount(guid, row) {
        $$('#accounts-table tbody tr').forEach(function (r) { r.classList.remove('selected'); });
        if (row) row.classList.add('selected');
        api('GET', '/admin/sys/accounts/' + encodeURIComponent(guid))
            .then(function (a) { SELECTED_ACCOUNT = a; renderAccountDetail(a); })
            .catch(function (e) { toast(e.message, true); });
    }

    function renderAccountDetail(a) {
        var d = $('#account-detail');
        d.classList.remove('empty');
        var allProvs = ['OPENREALM_PLAYER', 'OPENREALM_DEMO', 'OPENREALM_MODERATOR', 'OPENREALM_EDITOR', 'OPENREALM_ADMIN', 'OPENREALM_SYS_ADMIN'];
        var provHtml = allProvs.map(function (p) {
            var checked = (a.accountProvisions || []).indexOf(p) >= 0 ? 'checked' : '';
            return '<label style="display:block;font-size:12px;color:var(--text);"><input type="checkbox" data-prov="' + p + '" ' + checked + '> ' + p + '</label>';
        }).join('');

        d.innerHTML =
            '<h3>' + escapeHtml(a.accountName || a.email) + '</h3>' +
            '<div class="field"><label>Email</label><input id="d-email" type="text" value="' + escapeHtml(a.email || '') + '"></div>' +
            '<div class="field"><label>Account name</label><input id="d-name" type="text" value="' + escapeHtml(a.accountName || '') + '"></div>' +
            '<div class="field"><label>External ID</label><input id="d-extid" type="number" value="' + (a.externalId || 0) + '"></div>' +
            '<div class="field"><label>GUID</label><input type="text" value="' + escapeHtml(a.accountGuid || '') + '" readonly></div>' +
            '<div class="field"><label>Provisions</label><div id="d-provs">' + provHtml + '</div></div>' +
            '<div class="actions">' +
                '<button id="d-save" class="primary">Save</button>' +
                '<button id="d-pw">Reset password</button>' +
                '<button id="d-delete" class="danger">Delete account</button>' +
            '</div>' +
            '<div class="card">' +
                '<h3>Set fame</h3>' +
                '<div class="form-grid">' +
                    '<label>Account fame <input id="d-fame" type="number" value="0"></label>' +
                '</div>' +
                '<button id="d-fame-btn">Apply fame</button>' +
            '</div>' +
            '<div class="card">' +
                '<h3>Give character</h3>' +
                '<div class="form-grid">' +
                    '<label>Class id <input id="d-charclass" type="number" value="0"></label>' +
                    '<label>Initial XP (optional) <input id="d-charxp" type="number" placeholder="0"></label>' +
                '</div>' +
                '<button id="d-give-char">Grant character</button>' +
            '</div>' +
            '<div class="card">' +
                '<h3>Give chest</h3>' +
                '<div class="field"><label>Items JSON (array of {itemId, stackCount?, enchantments?})</label>' +
                    '<textarea id="d-chest-items">[\n  { "itemId": 47, "stackCount": 1 }\n]</textarea>' +
                '</div>' +
                '<button id="d-give-chest">Grant chest</button>' +
            '</div>';

        $('#d-save').addEventListener('click', function () { saveAccount(a.accountGuid); });
        $('#d-pw').addEventListener('click', function () { resetPassword(a.accountGuid); });
        $('#d-delete').addEventListener('click', function () { deleteAccount(a.accountGuid); });
        $('#d-fame-btn').addEventListener('click', function () { setFame(a.accountGuid); });
        $('#d-give-char').addEventListener('click', function () { giveCharacter(a.accountGuid); });
        $('#d-give-chest').addEventListener('click', function () { giveChest(a.accountGuid); });
    }

    function gatherProvisions() {
        return $$('#d-provs input[type=checkbox]')
            .filter(function (cb) { return cb.checked; })
            .map(function (cb) { return cb.dataset.prov; });
    }

    function saveAccount(guid) {
        var body = {
            accountGuid: guid,
            email: $('#d-email').value.trim(),
            accountName: $('#d-name').value.trim(),
            externalId: parseInt($('#d-extid').value, 10) || 0,
            accountProvisions: gatherProvisions()
        };
        api('PUT', '/admin/sys/accounts/' + encodeURIComponent(guid), body)
            .then(function () { toast('Account saved.'); searchAccounts(); })
            .catch(function (e) { toast(e.message, true); });
    }

    function resetPassword(guid) {
        var pw = window.prompt('New password for account ' + guid + ':');
        if (!pw) return;
        api('POST', '/admin/sys/accounts/' + encodeURIComponent(guid) + '/password', { newPassword: pw })
            .then(function () { toast('Password reset.'); })
            .catch(function (e) { toast(e.message, true); });
    }

    function deleteAccount(guid) {
        if (!window.confirm('Permanently delete account ' + guid + '? This removes characters, chests, and tokens.')) return;
        api('DELETE', '/admin/sys/accounts/' + encodeURIComponent(guid))
            .then(function () {
                toast('Account deleted.');
                $('#account-detail').classList.add('empty');
                $('#account-detail').innerHTML = '<p class="muted">Select an account to manage.</p>';
                searchAccounts();
            })
            .catch(function (e) { toast(e.message, true); });
    }

    function setFame(guid) {
        var amount = parseInt($('#d-fame').value, 10);
        if (isNaN(amount)) { toast('Fame must be a number.', true); return; }
        api('POST', '/admin/sys/accounts/' + encodeURIComponent(guid) + '/fame?amount=' + amount)
            .then(function () { toast('Fame set to ' + amount + '.'); })
            .catch(function (e) { toast(e.message, true); });
    }

    function giveCharacter(guid) {
        var classId = parseInt($('#d-charclass').value, 10);
        var xpRaw = $('#d-charxp').value;
        var xp = xpRaw ? parseInt(xpRaw, 10) : null;
        api('POST', '/admin/sys/accounts/' + encodeURIComponent(guid) + '/characters', { characterClass: classId, xp: xp })
            .then(function () { toast('Character granted.'); })
            .catch(function (e) { toast(e.message, true); });
    }

    function giveChest(guid) {
        var raw = $('#d-chest-items').value;
        var items;
        try { items = JSON.parse(raw); } catch (e) { toast('Invalid items JSON.', true); return; }
        api('POST', '/admin/sys/accounts/' + encodeURIComponent(guid) + '/chests', { items: items })
            .then(function () { toast('Chest granted.'); })
            .catch(function (e) { toast(e.message, true); });
    }

    // --- BANS ------------------------------------------------------------

    function refreshBans() {
        api('GET', '/admin/sys/bans')
            .then(function (rows) {
                var tbody = $('#bans-table tbody');
                tbody.innerHTML = '';
                if (!rows || !rows.length) {
                    tbody.innerHTML = '<tr><td colspan="5" class="muted">No active bans.</td></tr>';
                    return;
                }
                rows.forEach(function (b) {
                    var tr = document.createElement('tr');
                    tr.innerHTML = '<td class="nowrap">' + escapeHtml(b.ip) + '</td>' +
                        '<td><span class="tag ' + escapeHtml(b.level) + '">' + escapeHtml(b.level) + '</span></td>' +
                        '<td class="nowrap">' + fmtTime(b.expiresAt) + ' (' + fmtRemaining(b.remainingSeconds) + ')</td>' +
                        '<td>' + escapeHtml(b.reason || '') + '</td>' +
                        '<td><button data-ip="' + escapeHtml(b.ip) + '" class="unban-btn danger">Unban</button></td>';
                    tbody.appendChild(tr);
                });
                $$('.unban-btn').forEach(function (btn) {
                    btn.addEventListener('click', function () {
                        var ip = btn.dataset.ip;
                        if (!window.confirm('Unban ' + ip + '?')) return;
                        api('DELETE', '/admin/sys/bans/' + encodeURIComponent(ip))
                            .then(function () { toast('Unbanned ' + ip); refreshBans(); })
                            .catch(function (e) { toast(e.message, true); });
                    });
                });
            })
            .catch(function (e) { toast(e.message, true); });
    }

    function addBan() {
        var ip = $('#ban-ip').value.trim();
        var mins = parseInt($('#ban-duration').value, 10);
        var reason = $('#ban-reason').value.trim();
        if (!ip || isNaN(mins) || mins <= 0) { toast('IP and positive duration required.', true); return; }
        api('POST', '/admin/sys/bans', { ip: ip, durationSeconds: mins * 60, reason: reason })
            .then(function () {
                toast('Ban applied to ' + ip);
                $('#ban-ip').value = '';
                refreshBans();
            })
            .catch(function (e) { toast(e.message, true); });
    }

    // --- AUDIT -----------------------------------------------------------

    function refreshAudit() {
        api('GET', '/admin/sys/audit?limit=200')
            .then(function (rows) {
                var tbody = $('#audit-table tbody');
                tbody.innerHTML = '';
                if (!rows || !rows.length) {
                    tbody.innerHTML = '<tr><td colspan="6" class="muted">No audit entries yet.</td></tr>';
                    return;
                }
                rows.forEach(function (e) {
                    var tr = document.createElement('tr');
                    tr.innerHTML = '<td class="nowrap">' + fmtTime(e.timestamp) + '</td>' +
                        '<td><span class="tag">' + escapeHtml(e.kind) + '</span></td>' +
                        '<td class="nowrap">' + escapeHtml(e.ip || '') + '</td>' +
                        '<td>' + escapeHtml(e.path || '') + '</td>' +
                        '<td>' + escapeHtml(e.message || '') + '</td>' +
                        '<td><button data-ip="' + escapeHtml(e.ip || '') + '" class="audit-ban-btn">Ban this IP</button></td>';
                    tbody.appendChild(tr);
                });
                $$('.audit-ban-btn').forEach(function (btn) {
                    btn.addEventListener('click', function () {
                        var ip = btn.dataset.ip;
                        if (!ip) return;
                        switchSection('bans');
                        $('#ban-ip').value = ip;
                        $('#ban-reason').value = 'flagged from audit log';
                        $('#ban-ip').focus();
                    });
                });
            })
            .catch(function (e) {
                if (e.status === 401) { logout(); return; }
                toast(e.message, true);
            });
    }

    // --- WIRING ----------------------------------------------------------

    document.addEventListener('DOMContentLoaded', function () {
        $('#login-submit').addEventListener('click', doLogin);
        $('#login-password').addEventListener('keydown', function (e) { if (e.key === 'Enter') doLogin(); });
        $('#logout-btn').addEventListener('click', logout);

        $$('.nav-item').forEach(function (b) {
            b.addEventListener('click', function () { switchSection(b.dataset.section); });
        });

        $('#account-search-btn').addEventListener('click', searchAccounts);
        $('#account-search').addEventListener('keydown', function (e) { if (e.key === 'Enter') searchAccounts(); });

        $('#bans-refresh').addEventListener('click', refreshBans);
        $('#ban-add').addEventListener('click', addBan);

        $('#audit-refresh').addEventListener('click', refreshAudit);
        $('#audit-auto').addEventListener('change', function () {
            if (AUDIT_TIMER) { clearInterval(AUDIT_TIMER); AUDIT_TIMER = null; }
            if ($('#audit-auto').checked && SECTION === 'audit') {
                AUDIT_TIMER = setInterval(refreshAudit, 5000);
            }
        });

        // WHY: if a token is already in sessionStorage from a previous tab, try
        // to reuse it so a refresh doesn't force re-login.
        if (token()) {
            api('GET', '/admin/sys/whoami')
                .then(function (acct) {
                    if (acct && acct.accountProvisions && acct.accountProvisions.indexOf('OPENREALM_SYS_ADMIN') >= 0) {
                        showApp(acct);
                    } else {
                        setToken(null);
                    }
                })
                .catch(function () { setToken(null); });
        }
    });
})();
