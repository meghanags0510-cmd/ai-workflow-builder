import { useState } from 'react';
import { useRouter } from 'next/router';
import { useSignInEmailPassword, useSignUpEmailPassword } from '@nhost/react';

export default function Login() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [mode, setMode] = useState('signin');
  const router = useRouter();
  const { signInEmailPassword, isLoading: signingIn, isError: signInErr, error: signInError } =
    useSignInEmailPassword();
  const { signUpEmailPassword, isLoading: signingUp, isError: signUpErr, error: signUpError } =
    useSignUpEmailPassword();

  async function handleSubmit(e) {
    e.preventDefault();
    const result =
      mode === 'signin'
        ? await signInEmailPassword(email, password)
        : await signUpEmailPassword(email, password);
    if (result.isSuccess) router.push('/');
  }

  return (
    <div className="auth-wrap">
      <h1>AI Agent Workflow Builder</h1>
      <form onSubmit={handleSubmit} className="auth-form">
        <input type="email" placeholder="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
        <input type="password" placeholder="password" value={password} onChange={(e) => setPassword(e.target.value)} required />
        <button type="submit" disabled={signingIn || signingUp}>
          {mode === 'signin' ? 'Sign in' : 'Sign up'}
        </button>
        {(signInErr || signUpErr) && <p className="error">{signInError?.message || signUpError?.message}</p>}
      </form>
      <button className="link" onClick={() => setMode(mode === 'signin' ? 'signup' : 'signin')}>
        {mode === 'signin' ? 'Need an account? Sign up' : 'Have an account? Sign in'}
      </button>
      <p className="hint">
        After signup, an owner must add you to an organization via the <code>org_members</code> table
        (Hasura console) — org membership is not self-service in this demo.
      </p>
    </div>
  );
}
