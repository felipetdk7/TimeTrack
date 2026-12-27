import { useEffect, useState } from 'react';
import { api, ApiError } from './services/api';

type TokenRow = {
  id: string;
  name: string;
  tokenPrefix: string;
  createdAt: string;
  lastUsedAt: string | null;
};

export function AgentsPanel() {
  const [tokens, setTokens] = useState<TokenRow[]>([]);
  const [name, setName] = useState('Cloky');
  const [freshToken, setFreshToken] = useState('');
  const [error, setError] = useState('');
  const [copied, setCopied] = useState('');
  const endpoint = window.location.origin + '/mcp';

  const reload = async () => {
    try {
      const res = await api.listTokens();
      setTokens(res.tokens || []);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'No se pudieron cargar los tokens.');
    }
  };

  useEffect(() => {
    void reload();
  }, []);

  const copy = async (value: string, label: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(label);
      setTimeout(() => setCopied(''), 2000);
    } catch {
      setError('No se pudo copiar. Copia el texto manualmente.');
    }
  };

  return (
    <div className="space-y-5 max-w-3xl">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Agentes / MCP</h2>
        <p className="text-sm text-slate-500 mt-1">
          Conecta un agente como Cloky con un token personal. El token solo actúa sobre tus datos.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
        <p className="text-xs font-semibold text-slate-500">URL del endpoint MCP</p>
        <div className="flex flex-wrap items-center gap-2">
          <code className="text-xs bg-slate-50 border border-slate-200 rounded-lg px-2.5 py-1.5 break-all">
            {endpoint}
          </code>
          <button
            type="button"
            onClick={() => void copy(endpoint, 'url')}
            className="bg-slate-900 hover:bg-slate-800 text-white px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
          >
            {copied === 'url' ? 'Copiado' : 'Copiar'}
          </button>
        </div>
        <p className="text-xs text-slate-500">
          Usa autenticación <span className="font-mono">Authorization: Bearer &lt;token&gt;</span>.
        </p>
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
        <p className="text-sm font-semibold text-slate-800">Crear token personal</p>
        <div className="flex flex-wrap gap-2">
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Nombre, por ejemplo Cloky"
            className="flex-1 min-w-[12rem] text-sm border border-slate-200 rounded-lg px-3 py-1.5"
          />
          <button
            type="button"
            onClick={async () => {
              setError('');
              try {
                const res = await api.createToken(name.trim() || 'Cloky');
                setFreshToken(res.token);
                await reload();
              } catch (e) {
                setError(e instanceof ApiError ? e.message : 'No se pudo crear el token.');
              }
            }}
            className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
          >
            Crear token
          </button>
        </div>
        {freshToken && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 space-y-2">
            <p className="text-xs font-semibold text-amber-800">
              Copia este token ahora. Solo se muestra una vez.
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <code className="text-xs break-all bg-white border border-amber-200 rounded-lg px-2.5 py-1.5">
                {freshToken}
              </code>
              <button
                type="button"
                onClick={() => void copy(freshToken, 'token')}
                className="bg-amber-700 hover:bg-amber-800 text-white px-3 py-1.5 rounded-lg text-xs font-semibold cursor-pointer"
              >
                {copied === 'token' ? 'Copiado' : 'Copiar token'}
              </button>
            </div>
          </div>
        )}
        {error && <p className="text-xs text-red-600">{error}</p>}
      </div>

      <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-2">
        <p className="text-sm font-semibold text-slate-800">Tokens activos</p>
        {tokens.length === 0 ? (
          <p className="text-xs text-slate-400">Todavía no tienes tokens.</p>
        ) : (
          <ul className="divide-y divide-slate-100">
            {tokens.map((t) => (
              <li key={t.id} className="py-2 flex flex-wrap items-center gap-2 justify-between">
                <div className="min-w-0">
                  <p className="text-sm font-medium text-slate-800">{t.name}</p>
                  <p className="text-xs text-slate-500 font-mono">
                    {t.tokenPrefix}… · creado {t.createdAt.slice(0, 10)}
                    {t.lastUsedAt ? ' · último uso ' + t.lastUsedAt.slice(0, 10) : ''}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    setError('');
                    try {
                      await api.revokeToken(t.id);
                      if (freshToken.startsWith(t.tokenPrefix)) setFreshToken('');
                      await reload();
                    } catch (e) {
                      setError(e instanceof ApiError ? e.message : 'No se pudo revocar el token.');
                    }
                  }}
                  className="text-xs font-semibold text-red-600 hover:text-red-700 border border-red-200 rounded-lg px-2.5 py-1 cursor-pointer"
                >
                  Revocar
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
