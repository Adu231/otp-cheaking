import 'package:flutter/services.dart';
import 'package:permission_handler/permission_handler.dart';
import '../core/constants/app_constants.dart';
import '../models/sms_message.dart';

typedef SmsStatusCallback = void Function(String messageId, SmsStatus status, String? errorMessage);
typedef NativeConnectionCallback = void Function(bool isConnected, String message);
typedef NativeMessageCallback = void Function(Map<String, dynamic> taskData);

class SmsDispatcherService {
  static const MethodChannel _channel = MethodChannel(AppConstants.smsMethodChannel);

  SmsStatusCallback? onStatusChanged;
  NativeConnectionCallback? onConnectionChanged;
  NativeMessageCallback? onMessageDispatched;

  SmsDispatcherService() {
    _channel.setMethodCallHandler(_handleNativeMethodCall);
  }

  /// Normalize phone numbers (especially Indian 10-digit formats) to standard E.164
  static String normalizePhoneNumber(String input) {
    if (input.isEmpty) return '';
    final cleaned = input.replaceAll(RegExp(r'[\s\-()]'), '');
    if (RegExp(r'^[6-9]\d{9}$').hasMatch(cleaned)) {
      return '+91$cleaned';
    }
    if (RegExp(r'^0[6-9]\d{9}$').hasMatch(cleaned)) {
      return '+91${cleaned.substring(1)}';
    }
    if (RegExp(r'^91[6-9]\d{9}$').hasMatch(cleaned)) {
      return '+$cleaned';
    }
    return cleaned;
  }

  Future<dynamic> _handleNativeMethodCall(MethodCall call) async {
    if (call.method == 'onSmsStatusUpdated') {
      final Map<dynamic, dynamic> args = call.arguments as Map<dynamic, dynamic>;
      final String messageId = args['messageId']?.toString() ?? '';
      final String statusStr = args['status']?.toString() ?? '';
      final String? errorMessage = args['errorMessage']?.toString();

      SmsStatus status = SmsStatus.pending;
      if (statusStr == 'Sent') {
        status = SmsStatus.sent;
      } else if (statusStr == 'Delivered') {
        status = SmsStatus.delivered;
      } else if (statusStr == 'Failed' || statusStr == 'DeliveryFailed') {
        status = SmsStatus.failed;
      }

      onStatusChanged?.call(messageId, status, errorMessage);
    } else if (call.method == 'onConnectionStatusChanged') {
      final Map<dynamic, dynamic> args = call.arguments as Map<dynamic, dynamic>;
      final bool isConnected = args['isConnected'] as bool? ?? false;
      final String message = args['message']?.toString() ?? '';
      onConnectionChanged?.call(isConnected, message);
    } else if (call.method == 'onMessageDispatched') {
      final Map<dynamic, dynamic> args = call.arguments as Map<dynamic, dynamic>;
      onMessageDispatched?.call(Map<String, dynamic>.from(args));
    }
  }

  /// Dispatch SMS through native Android SmsManager
  Future<bool> sendSms({
    required String phoneNumber,
    required String message,
    required String messageId,
    int simSlot = 0,
  }) async {
    final cleanPhone = normalizePhoneNumber(phoneNumber);
    if (cleanPhone.isEmpty) {
      onStatusChanged?.call(messageId, SmsStatus.failed, 'Invalid recipient phone number');
      return false;
    }

    // Check runtime permission before invoking native layer
    final smsPermission = await Permission.sms.status;
    if (!smsPermission.isGranted) {
      final requested = await Permission.sms.request();
      if (!requested.isGranted) {
        onStatusChanged?.call(
          messageId,
          SmsStatus.failed,
          'SEND_SMS permission not granted. Please grant SMS permissions in App Info.',
        );
        return false;
      }
    }

    try {
      final result = await _channel.invokeMethod<Map<dynamic, dynamic>>('sendSMS', {
        'phoneNumber': cleanPhone,
        'message': message,
        'messageId': messageId,
        'simSlot': simSlot,
      });

      return result != null && result['success'] == true;
    } on PlatformException catch (e) {
      onStatusChanged?.call(messageId, SmsStatus.failed, e.message ?? 'Native SMS error');
      return false;
    } catch (e) {
      onStatusChanged?.call(messageId, SmsStatus.failed, e.toString());
      return false;
    }
  }

  /// Query native service status
  Future<bool> isServiceRunning() async {
    try {
      final bool? running = await _channel.invokeMethod<bool>('isServiceRunning');
      return running ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Query native connection status
  Future<Map<String, dynamic>> getConnectionStatus() async {
    try {
      final Map<dynamic, dynamic>? res =
          await _channel.invokeMethod<Map<dynamic, dynamic>>('getConnectionStatus');
      if (res != null) {
        return Map<String, dynamic>.from(res);
      }
    } catch (_) {}
    return {'isConnected': false, 'message': 'Unknown'};
  }

  /// Retrieve gateway secret token from Android Keystore-backed storage
  Future<String> getGatewayToken() async {
    try {
      final String? token = await _channel.invokeMethod<String>('getGatewayToken');
      return token?.trim() ?? '';
    } catch (_) {
      return '';
    }
  }

  /// Persist gateway secret token in Android Keystore-backed storage
  Future<bool> setGatewayToken(String token) async {
    try {
      final bool? saved = await _channel.invokeMethod<bool>('setGatewayToken', {
        'token': token.trim(),
      });
      return saved ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Clear gateway secret token from Android Keystore-backed storage
  Future<void> clearGatewayToken() async {
    try {
      await _channel.invokeMethod('clearGatewayToken');
    } catch (_) {}
  }

  /// Sync configuration to native Android SharedPreferences
  Future<void> syncNativeConfig({
    required String backendUrl,
    required String deviceToken,
    required int pollingInterval,
    required int simSlot,
  }) async {
    try {
      await _channel.invokeMethod('syncNativeConfig', {
        'backendUrl': backendUrl,
        'deviceToken': deviceToken,
        'pollingInterval': pollingInterval,
        'simSlot': simSlot,
      });
    } catch (_) {}
  }

  /// Check whether battery optimization is ignored for this app
  Future<bool> isBatteryOptimizationIgnored() async {
    try {
      final bool? ignored = await _channel.invokeMethod<bool>('isBatteryOptimizationIgnored');
      return ignored ?? true;
    } catch (_) {
      return true;
    }
  }

  /// Launch system dialog to request battery optimization ignore
  Future<bool> requestIgnoreBatteryOptimizations() async {
    try {
      final bool? res = await _channel.invokeMethod<bool>('requestIgnoreBatteryOptimizations');
      return res ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Retrieve active SIM cards present in device
  Future<List<Map<String, dynamic>>> getActiveSimCards() async {
    try {
      final List<dynamic>? list = await _channel.invokeListMethod<dynamic>('getSimCards');
      if (list == null) return [];
      return list.map((item) => Map<String, dynamic>.from(item as Map)).toList();
    } catch (_) {
      return [];
    }
  }

  /// Check if device telephony is SMS capable
  Future<bool> isSmsCapable() async {
    try {
      final bool? capable = await _channel.invokeMethod<bool>('canSendSms');
      return capable ?? true;
    } catch (_) {
      return true;
    }
  }

  /// Start persistent Android Foreground Service with sticky notification
  Future<bool> startForegroundService() async {
    try {
      final bool? res = await _channel.invokeMethod<bool>('startForegroundService');
      return res ?? false;
    } catch (_) {
      return false;
    }
  }

  /// Stop persistent Android Foreground Service
  Future<bool> stopForegroundService() async {
    try {
      final bool? res = await _channel.invokeMethod<bool>('stopForegroundService');
      return res ?? false;
    } catch (_) {
      return false;
    }
  }
}
