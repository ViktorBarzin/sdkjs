/*
 * SPDX-FileCopyrightText: 2026 Euro-Office contributors
 * SPDX-License-Identifier: AGPL-3.0-only
 */

$(function () {
	QUnit.module("Co-authoring early auth");

	const openCmd = {"c": "open", "id": "doc"};

	function createCoApi() {
		const coApi = new AscCommon.CDocsCoApi()._CoAuthoringApi;
		const user = new AscCommon.asc_CUser();
		user.setId("user");
		coApi._user = user;
		coApi.sent = [];
		coApi._send = function (data) {
			coApi.sent.push(data);
		};
		coApi.handled = [];
		coApi.onWarning = function (code) {
			coApi.handled.push(code);
		};
		return coApi;
	}

	function warning(code) {
		return {"type": "warning", "code": code};
	}

	function sentTypes(coApi) {
		return coApi.sent.map(function (data) {
			return data["type"];
		});
	}

	QUnit.test("Without authEarly, auth sends the auth and messages are handled at once", function (assert) {
		const coApi = createCoApi();
		coApi.auth(false, openCmd);
		assert.deepEqual(sentTypes(coApi), ["auth"], "auth sent");
		assert.deepEqual(coApi.sent[0]["openCmd"], openCmd, "with the open command");
		coApi._onSocketMessage(warning(1));
		assert.deepEqual(coApi.handled, [1], "message handled");
	});

	QUnit.test("authEarly sends the auth once and holds the answers until auth", function (assert) {
		const coApi = createCoApi();
		coApi.authEarly(openCmd);
		coApi.authEarly(openCmd);
		assert.deepEqual(sentTypes(coApi), ["auth"], "one auth sent");
		assert.deepEqual(coApi.sent[0]["openCmd"], openCmd, "with the open command");

		coApi._onSocketMessage(warning(1));
		coApi._onSocketMessage(warning(2));
		assert.deepEqual(coApi.handled, [], "answers held");

		coApi.auth(false, openCmd);
		assert.deepEqual(sentTypes(coApi), ["auth"], "auth is not sent again");
		assert.deepEqual(coApi.handled, [1, 2], "answers handled in order");

		coApi._onSocketMessage(warning(3));
		assert.deepEqual(coApi.handled, [1, 2, 3], "later messages handled at once");
	});

	QUnit.test("authChanges parts are acknowledged while the other answers are held", function (assert) {
		const coApi = createCoApi();
		coApi.authEarly(openCmd);
		coApi._onSocketMessage({"type": "authChanges", "changes": ["a"]});
		assert.deepEqual(sentTypes(coApi), ["auth", "authChangesAck"], "ack sent at once");
		coApi._onSocketMessage(warning(1));
		assert.deepEqual(coApi.handled, [], "other answers held");
	});

	QUnit.test("An explicit close ends the hold, and auth then sends the auth again", function (assert) {
		const coApi = createCoApi();
		coApi.authEarly(openCmd);
		coApi._onSocketMessage(warning(1));
		coApi._onServerClose(true);
		assert.deepEqual(coApi.handled, [1], "answers before the close handled");

		coApi.auth(false, openCmd);
		assert.deepEqual(sentTypes(coApi), ["auth", "auth"], "auth sent again");
	});

	QUnit.test("A close that reconnects drops the held answers, and auth then sends the auth again", function (assert) {
		const coApi = createCoApi();
		coApi.authEarly(openCmd);
		coApi._onSocketMessage(warning(1));
		coApi._onSocketMessage({"type": "authChanges", "changes": ["change"]});
		coApi._onServerClose(false);
		assert.deepEqual(coApi.handled, [], "answers of the lost connection dropped");
		assert.deepEqual(coApi._authChanges, [], "authChanges parts of the lost connection dropped");
		assert.strictEqual(coApi.get_isAuth(), false, "not authorized");

		coApi._onSocketMessage(warning(2));
		assert.deepEqual(coApi.handled, [2], "messages after the close handled at once");
		coApi.auth(false, openCmd);
		assert.deepEqual(sentTypes(coApi), ["auth", "authChangesAck", "auth"], "auth sent again");
	});

	QUnit.test("A close that reconnects without authEarly keeps the authChanges parts", function (assert) {
		const coApi = createCoApi();
		coApi._onSocketMessage({"type": "authChanges", "changes": ["change"]});
		coApi._onServerClose(false);
		assert.deepEqual(coApi._authChanges, [["change"]], "authChanges parts kept, as on main");
	});

	QUnit.test("The hold ends after maxEarlyAuthMessages messages", function (assert) {
		const coApi = createCoApi();
		coApi.maxEarlyAuthMessages = 3;
		coApi.authEarly(openCmd);
		coApi._onSocketMessage(warning(1));
		coApi._onSocketMessage(warning(2));
		assert.deepEqual(coApi.handled, [], "held below the limit");
		coApi._onSocketMessage(warning(3));
		assert.deepEqual(coApi.handled, [1, 2, 3], "handled at the limit");
		coApi._onSocketMessage(warning(4));
		assert.deepEqual(coApi.handled, [1, 2, 3, 4], "later messages handled at once");

		coApi.auth(false, openCmd);
		assert.deepEqual(sentTypes(coApi), ["auth"], "auth is not sent again");
	});

	QUnit.module("Editor sends the open auth early");

	function createEditor(licenseType) {
		const editor = new AscCommon.baseEditorsApi({});
		editor.DocInfo = new Asc.asc_CDocInfo();
		editor.CoAuthoringApi._onlineWork = true;
		const coApi = editor.CoAuthoringApi._CoAuthoringApi;
		const user = new AscCommon.asc_CUser();
		user.setId("user");
		coApi._user = user;
		editor.events = [];
		coApi._send = function (data) {
			editor.events.push("send " + data["type"]);
		};
		coApi.onWarning = function () {
			editor.events.push("handle answer");
		};
		const eventNames = {"asc_onGetEditorPermissions": "permissions", "asc_onStartAction": "start open"};
		editor.sendEvent = function (name) {
			if (eventNames[name]) {
				editor.events.push(eventNames[name]);
			}
		};
		editor.licenseResult = {"type": licenseType};
		editor.isOnLoadLicense = true;
		return editor;
	}

	QUnit.test("The auth goes out before the permissions event and the answers after the open starts", function (assert) {
		const editor = createEditor(Asc.c_oLicenseResult.Success);
		editor._onEndPermissions();
		editor.CoAuthoringApi._CoAuthoringApi._onSocketMessage(warning(1));
		editor.asc_LoadDocument();
		assert.deepEqual(editor.events, ["send auth", "permissions", "start open", "handle answer"]);
	});

	QUnit.test("With a license that does not open the document, the auth waits for asc_LoadDocument", function (assert) {
		const editor = createEditor(Asc.c_oLicenseResult.Expired);
		editor._onEndPermissions();
		assert.deepEqual(editor.events, ["permissions"]);
		editor.asc_LoadDocument();
		assert.deepEqual(editor.events, ["permissions", "start open", "send auth"]);
	});

	QUnit.test("asc_getCanOpenDocument is false only for the licenses that stop the open", function (assert) {
		const refused = ["Error", "Expired", "ExpiredTrial", "ExpiredLimited", "NotBefore"];
		const permissions = new AscCommon.asc_CAscEditorPermissions();
		for (const name in Asc.c_oLicenseResult) {
			permissions.setLicenseType(Asc.c_oLicenseResult[name]);
			assert.strictEqual(permissions.asc_getCanOpenDocument(), -1 === refused.indexOf(name), name);
		}
	});
});
