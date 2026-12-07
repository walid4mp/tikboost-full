// "Sign out" can be tapped again and again while a slow (cold-starting) server answers. The taps must join the
// sign-out already running instead of each sending its own /auth/logout (the server logs showed such a burst).
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:tikboz/providers/auth_provider.dart';
import 'package:tikboz/services/api_client.dart';

/// Counts the requests per "METHOD /path" and answers like a slow server.
class _SlowServer implements HttpClientAdapter {
  final Map<String, int> calls = {};

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final key = '${options.method} ${options.path}';
    calls[key] = (calls[key] ?? 0) + 1;
    await Future<void>.delayed(const Duration(milliseconds: 40));
    return ResponseBody.fromString(jsonEncode({'success': true}), 200, headers: {Headers.contentTypeHeader: [Headers.jsonContentType]});
  }

  @override
  void close({bool force = false}) {}
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  setUp(() {
    // the tokens live in the phone's secure storage: answer it here (nothing stored)
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('plugins.it_nomads.com/flutter_secure_storage'), (call) async => null);
    SharedPreferences.setMockInitialValues({});
  });

  test('taps on "sign out" while it runs send one /auth/logout; a later sign-out sends its own', () async {
    final server = _SlowServer();
    ApiClient.instance.dio.httpClientAdapter = server;
    final auth = AuthProvider();

    await Future.wait([for (var i = 0; i < 18; i++) auth.logout()]);
    expect(server.calls['POST /auth/logout'], 1);
    expect(server.calls['DELETE /notifications/device-token'], 1);
    expect(auth.state.user, isNull);
    expect(auth.state.token, isNull);

    await auth.logout();
    expect(server.calls['POST /auth/logout'], 2, reason: 'only overlapping taps are joined');
  });
}
