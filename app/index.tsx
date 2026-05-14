import { Redirect } from 'expo-router';
import { useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

import { AppShell } from '@/components/app-shell';
import { useAuth } from '@/lib/auth';
import { appTheme } from '@/lib/theme';

export default function LoginScreen() {
  const { authState, login } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);

  if (authState.status === 'authenticated') {
    return <Redirect href="/home" />;
  }

  const isSubmitting = authState.status === 'loading';
  const isDisabled = isSubmitting || !email.trim() || !password;

  const handleLogin = async () => {
    setError(null);

    try {
      await login({
        email,
        password,
      });
    } catch (loginError) {
      setError(loginError instanceof Error ? loginError.message : 'Unable to sign in right now.');
    }
  };

  return (
    <AppShell
      eyebrow="Smart Attendance"
      title="Student login"
      subtitle="Sign in with your student account to continue into the attendance app."
      headerContent={
        <View style={styles.brandBlock}>
          <View style={styles.logoWrap}>
            <Image resizeMode="contain" source={require('../assets/logo.png')} style={styles.logo} />
          </View>

          <View style={styles.brandTextGroup}>
            <Text style={styles.brandName}>VeriAttend</Text>
          </View>
        </View>
      }
    >
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.form}>
          <View style={styles.fieldGroup}>
            <Text style={styles.label}>Email</Text>
            <TextInput
              autoCapitalize="none"
              autoComplete="email"
              autoCorrect={false}
              keyboardType="email-address"
              onChangeText={setEmail}
              placeholder="student@example.com"
              placeholderTextColor={appTheme.colors.mutedText}
              style={styles.input}
              textContentType="username"
              value={email}
            />
          </View>

          <View style={styles.fieldGroup}>
            <Text style={styles.label}>Password</Text>
            <TextInput
              autoCapitalize="none"
              autoComplete="password"
              onChangeText={setPassword}
              onSubmitEditing={() => {
                if (!isDisabled) {
                  void handleLogin();
                }
              }}
              placeholder="Enter your password"
              placeholderTextColor={appTheme.colors.mutedText}
              secureTextEntry
              style={styles.input}
              textContentType="password"
              value={password}
            />
          </View>

          {error ? <Text style={styles.error}>{error}</Text> : null}

          <Pressable
            disabled={isDisabled}
            onPress={() => {
              void handleLogin();
            }}
            style={({ pressed }) => [
              styles.button,
              isDisabled && styles.buttonDisabled,
              pressed && !isDisabled && styles.buttonPressed,
            ]}
          >
            {isSubmitting ? (
              <ActivityIndicator color={appTheme.colors.surface} />
            ) : (
              <Text style={styles.buttonText}>Log in</Text>
            )}
          </Pressable>

        </View>
      </KeyboardAvoidingView>
    </AppShell>
  );
}

const styles = StyleSheet.create({
  brandBlock: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginBottom: 6,
  },
  logoWrap: {
    height: 82,
    width: 82,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 28,
    backgroundColor: appTheme.colors.surface,
    borderColor: appTheme.colors.border,
    borderWidth: 1,
  },
  logo: {
    height: 60,
    width: 60,
  },
  brandTextGroup: {
    flex: 1,
    gap: 10,
  },
  brandName: {
    color: appTheme.colors.text,
    fontFamily: appTheme.fonts.displayBold,
    fontSize: 36,
    lineHeight: 28,
  },
  badgeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  badge: {
    borderRadius: appTheme.radius.pill,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  badgeBlue: {
    backgroundColor: appTheme.colors.lightBlue,
    borderColor: appTheme.colors.attendanceBlue,
  },
  badgeGreen: {
    backgroundColor: appTheme.colors.lightGreen,
    borderColor: appTheme.colors.lateGreen,
  },
  badgeText: {
    color: appTheme.colors.text,
    fontFamily: appTheme.fonts.bodySemiBold,
    fontSize: 12,
  },
  form: {
    gap: 18,
  },
  fieldGroup: {
    gap: 8,
  },
  label: {
    color: appTheme.colors.text,
    fontFamily: appTheme.fonts.bodySemiBold,
    fontSize: 14,
  },
  input: {
    borderRadius: 18,
    backgroundColor: appTheme.colors.surfaceAlt,
    borderColor: appTheme.colors.border,
    borderWidth: 1,
    color: appTheme.colors.text,
    fontFamily: appTheme.fonts.bodyMedium,
    fontSize: 16,
    paddingHorizontal: 16,
    paddingVertical: 15,
  },
  error: {
    borderRadius: 18,
    backgroundColor: appTheme.colors.errorSoft,
    borderColor: appTheme.colors.errorBorder,
    borderWidth: 1,
    color: appTheme.colors.absentRed,
    fontFamily: appTheme.fonts.bodyMedium,
    fontSize: 14,
    lineHeight: 22,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  button: {
    alignItems: 'center',
    borderRadius: 20,
    backgroundColor: appTheme.colors.attendanceBlue,
    paddingVertical: 16,
    shadowColor: '#8CAFE8',
    shadowOffset: {
      width: 0,
      height: 12,
    },
    shadowOpacity: 0.2,
    shadowRadius: 18,
    elevation: 4,
  },
  buttonDisabled: {
    backgroundColor: '#A9C2F3',
  },
  buttonPressed: {
    opacity: 0.9,
    transform: [{ scale: 0.99 }],
  },
  buttonText: {
    color: appTheme.colors.surface,
    fontFamily: appTheme.fonts.bodyBold,
    fontSize: 16,
  },
  infoCard: {
    borderRadius: 22,
    backgroundColor: appTheme.colors.lightCream,
    borderColor: appTheme.colors.warningBorder,
    borderWidth: 1,
    gap: 8,
    padding: 18,
  },
  infoTitle: {
    color: appTheme.colors.text,
    fontFamily: appTheme.fonts.bodyBold,
    fontSize: 15,
  },
  infoText: {
    color: appTheme.colors.mutedText,
    fontFamily: appTheme.fonts.bodyRegular,
    fontSize: 14,
    lineHeight: 22,
  },
});
