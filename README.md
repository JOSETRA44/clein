# androidctl: diagnóstico y rescate de móviles Android por ADB (CLI y servidor MCP)

[![CI](https://github.com/JOSETRA44/clein/actions/workflows/ci.yml/badge.svg)](https://github.com/JOSETRA44/clein/actions/workflows/ci.yml)

`androidctl` (este repositorio, `clein`) es una herramienta de línea de comandos escrita en TypeScript para **depurar, diagnosticar y administrar teléfonos Android desde el PC** a través de `adb` (Android Debug Bridge). Sirve para ver por qué se llena el almacenamiento, revisar la red y los permisos de las apps, leer el logcat, instalar o quitar apps, copiar archivos, hacer copias de seguridad cifradas y **controlar un móvil con la pantalla rota** (lectura del árbol de UI, toques por texto y scrcpy).

Está pensada para desarrolladores Android, técnicos de reparación y cualquier persona que ya use `adb` y quiera respuestas legibles en lugar de salidas en bruto. Incluye además un **servidor MCP** (Model Context Protocol) para que un asistente de IA pueda usar las mismas operaciones con confirmación explícita y registro de auditoría.

Trabaja con: Android SDK platform-tools (`adb`, `fastboot`), [scrcpy](https://github.com/Genymobile/scrcpy) para la réplica de pantalla y Node.js 22 o superior. Está escrita para **Windows** (rutas por defecto, PowerShell, `winget`).

*In English:* androidctl is a TypeScript CLI and MCP server to debug, diagnose and manage Android phones over ADB from a Windows PC: storage, network, app permissions, logcat, files, encrypted backups and control of devices with a broken screen.

**Autor:** José Gabriel Huanaco Muñoz ([@JOSETRA44](https://github.com/JOSETRA44)), estudiante de Economía en la Universidad Nacional de San Agustín de Arequipa (UNSA).

## Requisitos

- Node.js 22 o superior.
- Android SDK platform-tools (`adb`). Se busca en `%LOCALAPPDATA%\Android\Sdk\platform-tools`, o en `ANDROID_SDK_ROOT` / `ANDROID_HOME`.
- Opcional: scrcpy, para `androidctl mirror` (`winget install --exact Genymobile.scrcpy`).
- En el teléfono: depuración USB activada y autorizada para este PC.

## Instalación

```powershell
git clone https://github.com/JOSETRA44/clein.git
cd clein
npm ci
npm run build
npm link          # opcional: deja el comando `androidctl` disponible en la terminal
```

Sin `npm link`, usa `node dist/main/cli.js` en lugar de `androidctl` en los ejemplos.

## Inicio rápido

```powershell
androidctl doctor                 # comprueba adb / fastboot / scrcpy y la conexión
androidctl devices                # dispositivos conectados y qué se puede hacer con cada uno
androidctl report                 # informe de salud completo con puntuación
androidctl report salud.html      # el mismo informe en HTML (o .md)
androidctl storage analyze        # en qué se va el almacenamiento
```

Con un solo dispositivo conectado no hace falta `--device`. Las rutas se pueden sobrescribir con `ANDROIDCTL_ADB_PATH`, `ANDROIDCTL_FASTBOOT_PATH`, `ANDROIDCTL_SCRCPY_PATH` y `ANDROIDCTL_DATA_DIR`. En Linux o macOS conviene definir `ANDROIDCTL_ADB_PATH` y `ANDROIDCTL_DATA_DIR`, porque los valores por defecto siguen la estructura de carpetas de Windows. Autocompletado: `androidctl completion powershell | Out-String | Invoke-Expression` (también hay `completion bash`).

## Comandos

| Área | Comandos |
|---|---|
| **Diagnóstico** | `devices` · `info` · `diagnose` · `monitor [--watch]` · `report [archivo.html\|.md]` · `screenshot [archivo.png]` · `doctor` |
| **Almacenamiento** | `storage analyze` · `storage largest [ruta]` · `storage trim-caches --yes` |
| **Red** | `net status [--watch]` (interfaces, gateway, señal Wi-Fi, DNS, DNS privado, VPN, apps escuchando en la red) · `net ping <host>` · `net wifi on\|off` |
| **ADB inalámbrico** | `wireless enable` (USB → Wi-Fi) · `wireless pair <host:puerto> <código>` · `wireless connect` · `wireless disconnect` · `wireless discover` (mDNS) |
| **Puertos** | `ports reverse 3000` (servidor de desarrollo del PC visible en el móvil) · `ports forward 9222 localabstract:chrome_devtools_remote` · `ports list` · `ports remove` |
| **Seguridad** | `perms audit` (apps por riesgo: permisos sensibles + accesibilidad, notificaciones, administrador, superposición…) · `perms show <pkg>` · `perms revoke\|grant <pkg> <permiso> --yes` · `audit` |
| **Apps y procesos** | `apps list\|info\|install\|uninstall\|restore\|launch\|stop\|clear` · `ps [--sort mem] [--watch]` |
| **Ficheros y logs** | `files ls\|pull\|push` (con progreso) · `logs [--min-level E] [--tag T] [--search txt] [--follow]` |
| **Shell** | `shell <comando…>` — los comandos de solo lectura se ejecutan directamente; los que cambian estado piden `--yes`; los que pueden borrar o inutilizar el dispositivo se rechazan siempre |
| **Sin pantalla** | `screen status\|wake\|stay-awake\|timeout\|record` · `ui dump [texto]` · `ui tap --text "Permitir"` · `ui wait --text …` · `input key\|tap\|swipe\|text` · `mirror` (scrcpy) · `reboot [recovery\|bootloader\|sideload] --yes` |
| **Backups** | `backup create\|status\|verify\|export` — AES-256-GCM por bloques, verificables |

Opciones globales: `-d/--device`, `--json`, `-w/--watch` (`--interval s`), `-f/--follow`, `-y/--yes`, `--no-color`, `--` (todo lo siguiente es posicional). `androidctl <grupo>` muestra la ayuda del grupo.

**Salida**: en terminal, colores, tablas y spinners (en stderr); redirigida, JSON (`{ success, data }`); `--follow`/`--watch` emiten NDJSON. `shell` se comporta como una shell: salida en bruto y el código de salida remoto.

**Códigos de salida**: `0` ok · `1` error · `2` entrada inválida · `3` no encontrado · `4` dispositivo no disponible · `5` integridad · `6` falta confirmación · `7` denegado por política.

## Dispositivos con la pantalla rota

Requisito: la depuración USB debe haber sido autorizada antes (adb no puede autorizarse sin pantalla).

1. `androidctl screen status` y `androidctl screen wake`.
2. `androidctl ui dump` lista lo que hay en pantalla (texto, id, coordenadas) aunque no se vea; `androidctl ui tap --text "Aceptar"` pulsa por texto.
3. `androidctl mirror` abre scrcpy para ver y controlar con ratón y teclado (`winget install --exact Genymobile.scrcpy`). Con `--otg`, scrcpy actúa como teclado/ratón USB.
4. Un bloqueo seguro (PIN, patrón, huella) lo desbloquea su propietario, por ejemplo a través de `mirror`; androidctl no introduce credenciales de desbloqueo.
5. Después: `backup create` para rescatar los datos.

## Seguridad

- **Confirmación**: toda operación que cambia el dispositivo exige `--yes` (CLI) o `confirm: true` (MCP); la regla vive en el dominio, no en la interfaz.
- **Política**: `ANDROIDCTL_POLICY=read-only` (o `androidctl-mcp --read-only`) rechaza cualquier escritura; en MCP las herramientas de escritura ni siquiera se anuncian.
- **Auditoría**: cada operación que cambia estado (también las denegadas) se añade a `%LOCALAPPDATA%\androidctl\audit.jsonl` con los secretos redactados; consúltalo con `androidctl audit`.
- **Shell**: cada línea se analiza como lo haría `sh` (comillas, escapes, `;`, `|`, `&&`, redirecciones, sustitución de comandos y variables sin comillas) y cada comando de la lista de solo lectura se revisa con sus argumentos: `logcat -c`, `find -delete`, `sed -i`, `awk 'BEGIN{system(…)}'`, `env <comando>` o `dumpsys battery set` piden confirmación. Ante la duda, pide `--yes`. `rm -r` sobre `/` se rechaza en cualquier forma, también dentro de `sh -c`. Límite de salida de 256 KB y tiempo máximo de 600 s.
- **Secretos**: el código de emparejamiento inalámbrico se pasa por stdin (no aparece en la lista de procesos); los secretos de backup se leen de `ANDROIDCTL_BACKUP_SECRET`.
- **MCP HTTP**: solo loopback, token Bearer obligatorio (comparación en tiempo constante), validación de `Host` y `Origin` contra DNS rebinding, cuerpo máximo de 4 MB, modo sin estado.

## MCP

```jsonc
// stdio
{ "mcpServers": { "androidctl": { "command": "node", "args": ["C:/ruta/clein/dist/main/mcp.js"] } } }
```

```powershell
# Streamable HTTP para varios clientes locales
$env:ANDROIDCTL_MCP_TOKEN = '<token largo>'
node dist/main/mcp.js --http --port 8765 [--read-only]
# endpoint: http://127.0.0.1:8765/mcp  ·  cabecera: Authorization: Bearer <token>
```

Expone todas las operaciones del catálogo como herramientas con esquemas zod y anotaciones `readOnlyHint`/`destructiveHint`; **resources** (`androidctl://devices`, `androidctl://audit`, `androidctl://device/{id}/report`) y **prompts** guiados (`storage_cleanup`, `broken_screen_rescue`, `security_audit`).

## Arquitectura

Clean Architecture; las dependencias solo apuntan hacia dentro y `test/architecture.test.ts` lo hace cumplir.

```
src/
  domain/          Reglas puras: dispositivos, jobs, backups, almacenamiento, vitales, red, riesgo de permisos,
                   política de shell, selectores de UI, health score, errores tipados
  application/     Casos de uso + puertos segregados por capacidad (StorageProbe, NetworkProbe, PermissionProbe,
                   ProcessProbe, ShellRunner, DeviceInput, UiInspector, ScreenControl, MirrorLauncher, AuditLog…)
  infrastructure/  Adaptadores: adb (parsers puros + probes), scrcpy, crypto de Node, ficheros, auditoría, configuración
  presentation/
    catalog.ts       Fuente única de cada operación (esquema, seguridad, handler)
    executor.ts      Puerta común: política → caso de uso → auditoría
    cli/             CLI, vistas, informes HTML/Markdown, autocompletado
    mcp/             Servidor MCP (tools, resources, prompts) y transporte HTTP
  main/            Composition root y puntos de entrada
```

### Extender

- **Nueva operación**: caso de uso → entrada en `presentation/catalog.ts` (+ vista opcional). Aparece en CLI, ayuda, autocompletado y MCP, y pasa por la misma política y auditoría.
- **Nuevo transporte** (MTP, root, agente en el dispositivo): implementa los puertos que soporte y cámbialo en `main/container.ts`.
- **Nuevas reglas**: umbrales y diagnósticos en `domain/`, probados sin dispositivo.

## Desarrollo y pruebas

```powershell
npm run check     # typecheck (src y test) + todos los tests
npm run build     # compila a dist/
npm run smoke     # tras build: arranca la CLI y el servidor MCP compilados (sin dispositivo)
```

Los tests usan dobles de prueba: no necesitan un teléfono ni `adb`, y no tocan ningún dispositivo. La integración continua ([`.github/workflows/ci.yml`](.github/workflows/ci.yml)) ejecuta lo mismo en cada push y pull request, en Windows y Linux con Node.js 22 y 24, y revisa las dependencias con `npm audit`.

## Telegram

Telegram requiere una cuenta de usuario MTProto con `TELEGRAM_API_ID` y `TELEGRAM_API_HASH`; un token de bot no se guarda ni se usa para acceder a Mensajes guardados. El proveedor está definido (`BackupProvider`) pero aún no conectado a ningún caso de uso.
