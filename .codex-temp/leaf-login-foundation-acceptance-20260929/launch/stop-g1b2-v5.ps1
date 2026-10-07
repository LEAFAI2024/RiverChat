param(
  [Parameter(Mandatory = $true)][string]$FrontendConfigPath,
  [string]$ProcessManifestPath = (Join-Path $PSScriptRoot 'process-manifest-v6.json'),
  [switch]$CheckOnly
)

$ErrorActionPreference = 'Stop'

$launchRoot = $PSScriptRoot
$manifestPath = $ProcessManifestPath
if (-not (Test-Path -LiteralPath $manifestPath -PathType Leaf)) {
  throw "MISSING_MANIFEST:$manifestPath"
}

$manifest = Get-Content -Raw -LiteralPath $manifestPath | ConvertFrom-Json
if ($manifest.status -in @('prepared', 'stopped')) {
  Write-Output "status=$($manifest.status); no v5 processes registered"
  return
}
if ($manifest.status -cnotin @('running', 'cleanup_failed')) { throw 'V5_MANIFEST_STATUS_INVALID' }

$taskRoot = (Resolve-Path (Join-Path $launchRoot '..\..\..')).Path
$allowedCandidates = @(
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-candidate-20261001-v5\packages\api\dist\index.cjs'),
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-candidate-20261005-v6\packages\api\dist\index.cjs'),
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-candidate-20261005-v7\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-candidate-20261005-v8\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-mcp-skills-candidate-20261005\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-work-sync-candidate-20261006\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-mcp-execution-candidate-20261006\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-community-context-candidate-20261006\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-record-limits-candidate-20261006\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-all-mcp-candidate-20261006\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v1\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v2\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v3\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v4\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v5\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v6\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v7\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v8\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v9\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v10\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v11\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-candidate-20261006-v12\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-official-pms-candidate-20261006-v1\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-official-pms-candidate-20261006-v2\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-official-pms-candidate-20261006-v3\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-native-groups-candidate-20261007\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-compact-whatsapp-candidate-20261007\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-todo-candidate-20261007\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-notebook-candidate-v2-20261007\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-notebook-candidate-v4-20261007\packages\api\dist\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-auth-recovery-20261007\index.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-quality-runtime-20261007\index.cjs'),
  (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-actions-runtime-20261007\index.cjs')
)
$allowedResolvers = @(
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-runtime-20261001-v5\resolve-runtime.cjs'),
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-runtime-20261005-v6\resolve-runtime.cjs'),
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-runtime-20261005-v7\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-work-demo-runtime-20261005-v8\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-mcp-skills-runtime-20261005\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-work-sync-runtime-20261006\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-mcp-execution-runtime-20261006\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-community-context-runtime-20261006\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-record-limits-runtime-20261006\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-all-mcp-runtime-20261006\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v1\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v2\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v3\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v4\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v5\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v6\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v7\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v8\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v9\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v10\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v11\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v12\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-official-pms-runtime-20261006-v1\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-official-pms-runtime-20261006-v2\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-official-pms-runtime-20261006-v3\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-native-groups-runtime-20261007\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-compact-whatsapp-runtime-20261007\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-todo-runtime-20261007\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-notebook-runtime-20261007\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-notebook-runtime-20261007\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-auth-recovery-20261007\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-quality-runtime-20261007\resolve-runtime.cjs')
  (Join-Path $taskRoot '.codex-temp\leaf-quality-runtime-20261007\resolve-session.cjs'),
  (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-actions-runtime-20261007\resolve-runtime.cjs')
)
$validPinPair =
  ([string]$manifest.candidate -ceq $allowedCandidates[0] -and [string]$manifest.resolver -ceq $allowedResolvers[0]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[1] -and [string]$manifest.resolver -ceq $allowedResolvers[1]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[2] -and [string]$manifest.resolver -ceq $allowedResolvers[2]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[3] -and [string]$manifest.resolver -in @($allowedResolvers[2],$allowedResolvers[3])) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[4] -and [string]$manifest.resolver -ceq $allowedResolvers[4]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[5] -and [string]$manifest.resolver -ceq $allowedResolvers[5]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[6] -and [string]$manifest.resolver -ceq $allowedResolvers[6]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[7] -and [string]$manifest.resolver -ceq $allowedResolvers[7]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[8] -and [string]$manifest.resolver -ceq $allowedResolvers[8]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[9] -and [string]$manifest.resolver -ceq $allowedResolvers[9]) -or
  ([string]$manifest.candidate -ceq $allowedCandidates[10] -and [string]$manifest.resolver -ceq $allowedResolvers[10] -and
    [string]$manifest.candidateSha256 -ceq 'BFE88347296AD32AD8DD3802EF1F29085EE3168D7A217A77378AB420B1EB5F73' -and
    [string]$manifest.resolverSha256 -ceq '5662F4C2D37C4AFAAEB6ED14EA1C428F792982A67EC63997BC76623FBE260923') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[11] -and [string]$manifest.resolver -ceq $allowedResolvers[11] -and
    [string]$manifest.candidateSha256 -ceq 'A2D7B29C31AC68D80FAC31252792F058A1C9D432BABCF211EC57F430AAF89DE7' -and
    [string]$manifest.resolverSha256 -ceq 'F7B374F1FE3000E7C22EDF1B4366E9CCDCC74199AC8B4A33F58C5B56B2CA8352') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[12] -and [string]$manifest.resolver -ceq $allowedResolvers[12] -and
    [string]$manifest.candidateSha256 -ceq '7138189CF5BAE1994CBFF23367B68122066F184C15BD37D0409F776992754BBC' -and
    [string]$manifest.resolverSha256 -ceq 'B4D66B4DB46E0FF9E8212F808A7C8CB1A07DBA3FE64C43E5F47427C99DFA1B31') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[13] -and [string]$manifest.resolver -ceq $allowedResolvers[13] -and
    [string]$manifest.candidateSha256 -ceq 'A0D1C966C1D62C7F014DDDC8491000F68BA285DEA476A9E789BC05572EEE0747' -and
    [string]$manifest.resolverSha256 -ceq '8D2989966982DCC79DAFDA40C5F49D66B96159A0AF22FD5D05430BADDFEFEF70') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[14] -and [string]$manifest.resolver -ceq $allowedResolvers[14] -and
    [string]$manifest.candidateSha256 -ceq '63B1C194A58B276F9E01EEE8FA64DA998E4A2D6D9434A1EC645C95090FEC7BAD' -and
    [string]$manifest.resolverSha256 -ceq 'B942DC3429120CA0F0E27AAB9A93D39A0E8764798B7FC0CA3786F9A4C3A922E2') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[15] -and [string]$manifest.resolver -ceq $allowedResolvers[15] -and
    [string]$manifest.candidateSha256 -ceq '2A640013B2C6DFE703B9CC8BD406F403DD8ECA7C419524AAC59C956C18A4B91A' -and
    [string]$manifest.resolverSha256 -ceq '59FCBDFC5745C83CA8839191EC940017E3A7517524D49AADCA63533ABEA4C7F1') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[16] -and [string]$manifest.resolver -ceq $allowedResolvers[16] -and
    [string]$manifest.candidateSha256 -ceq 'BFDE5D5D7A61049E8C2AE70E55588D8154FDC11705998B4C3BBF66F2FD252C19' -and
    [string]$manifest.resolverSha256 -ceq 'AE7AD7537409700AAEE60BE8F4457B2400A663E4AE55750833E73B54FABDCF31') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[17] -and [string]$manifest.resolver -ceq $allowedResolvers[17] -and
    [string]$manifest.candidateSha256 -ceq '6EE39E8136C7A7523D102EFBF41C2CE882D8710DD1568F0C9D618A9604F3D0EE' -and
    [string]$manifest.resolverSha256 -ceq 'F2CE889898874AD12DF1A3B0F6647F90B5EB7FC02429EA6418B316A255EC0A77') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[18] -and [string]$manifest.resolver -ceq $allowedResolvers[18] -and
    [string]$manifest.candidateSha256 -ceq '55F1B96BB1693FDC38B8E9764C585B8A10734FEFB328B8E89F32673A0503784F' -and
    [string]$manifest.resolverSha256 -ceq '843892658C6D6ABB2A7C07EF8CE5C974C6693C12383B9377558AC1D02BC35536') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[19] -and [string]$manifest.resolver -ceq $allowedResolvers[19] -and
    [string]$manifest.candidateSha256 -ceq '09ED760DC31BE019B8A825E667BDAA4241B54C71A346D31593BE5601B5FB7EDF' -and
    [string]$manifest.resolverSha256 -ceq '7526EE11DEE80D3821AA3A044FBD6491D6BFC006E6E5010824934C60318F8063') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[20] -and [string]$manifest.resolver -ceq $allowedResolvers[20] -and
    [string]$manifest.candidateSha256 -ceq '040E9E89B6BCCF1C7857B367BB4A8AF4EB345BF4045CBE59C94C1A5DB71FE17F' -and
    [string]$manifest.resolverSha256 -ceq '028E8B96E9656088C40D979AF4CE820E672422D3C9EA51D9A07E8CF7942A7B38') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[21] -and [string]$manifest.resolver -ceq $allowedResolvers[21] -and
    [string]$manifest.candidateSha256 -ceq '027FDC2B5B3F961CE87933AB2A34AEB5112DE9A34B86B0EB8630E1D1E3187FB8' -and
    [string]$manifest.resolverSha256 -ceq '27EF35F1DD12831F5F0033D4E6637EC8B7F8574A617AC2A863EF9217B778A3BC') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[22] -and [string]$manifest.resolver -ceq $allowedResolvers[22] -and
    [string]$manifest.candidateSha256 -ceq '44680E7858FFC6FC928D1484D29A869034FA6F4AC2E79F67CEF9083FBF6A8F15' -and
    [string]$manifest.resolverSha256 -ceq 'A288FF81005011227C3400CFB9835B5AC7311D4AA708C8A8F9CAB85CE91C4249') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[23] -and [string]$manifest.resolver -ceq $allowedResolvers[23] -and
    [string]$manifest.candidateSha256 -ceq '3F382E0A4776074E36F414E3E56435745C93494F2D4B6E51A6E2BCDF189861A0' -and
    [string]$manifest.resolverSha256 -ceq 'DA14A5E6A63A5B8C2F86C77B4D58AA96B74EA1FB06A678D8D39CCD3CB36571DF') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[24] -and [string]$manifest.resolver -ceq $allowedResolvers[24] -and
    [string]$manifest.candidateSha256 -ceq '88B7564876F63D781E93E27600C27FD442903936550788D4D38A1BC40F9BFD93' -and
    [string]$manifest.resolverSha256 -ceq '4DA8B46B78184682C91797CED0B184BFC918BE0C458303C240D7E243B06E5692') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[25] -and [string]$manifest.resolver -ceq $allowedResolvers[25] -and
    [string]$manifest.candidateSha256 -ceq '3C7EF9CE78E6951F30C1ECDABC7595E3FEBA2011F248B82BD6DF5401070CE35A' -and
    [string]$manifest.resolverSha256 -ceq '1D0F4D35974430BA7A9CEA26552BD2D5333CC1413595E9C4F2FFE2D301AE17F5') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[26] -and [string]$manifest.resolver -ceq $allowedResolvers[26] -and
    [string]$manifest.candidateSha256 -ceq '6C18AB15A7DA5A4CBA294C4A68864AFA2A58CCD3901F50167672AB3C6BCB7DEA' -and
    [string]$manifest.resolverSha256 -ceq '5660C26364EFC2450FD8BE9A3F425B80530BF7E0F9E331F2C7CDB31E9DE32A52') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[27] -and [string]$manifest.resolver -ceq $allowedResolvers[27] -and
    [string]$manifest.candidateSha256 -ceq '7366451EADDD60FAE9F0BA58F480315210408AAC546EA96585E8934EAE41AA5D' -and
    [string]$manifest.resolverSha256 -ceq '273C0CDD5E0E8D9C51728FB86B18452800EEDB51D415B11EC1EFDD3F55BD152C') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[28] -and [string]$manifest.resolver -ceq $allowedResolvers[28] -and
    [string]$manifest.candidateSha256 -ceq '956304F4403B6466DC6FD1A33337C83F7FB0DE870494487A87B8139D120D9B2B' -and
    [string]$manifest.resolverSha256 -ceq 'B33D59E843AE716FD1F43E6C8090EEC2D6160DA193D383C827494CDE4FE9F5C5') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[29] -and [string]$manifest.resolver -ceq $allowedResolvers[29] -and
    [string]$manifest.candidateSha256 -ceq 'AD212296470B46B17487DEA2A70AC39E1B581A5102BC6726A55CFE009A92172D' -and
    [string]$manifest.resolverSha256 -ceq '5630E1EC3D2D29BD20382B0038F9ED5BA6FF3A20CF0D9FDA81753643D2C8F286') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[30] -and [string]$manifest.resolver -ceq $allowedResolvers[30] -and
    [string]$manifest.candidateSha256 -ceq 'A587A00E84886E2885AF5A329BC799F9D88CA4EEFE2376D94210B0F39DC834C5' -and
    [string]$manifest.resolverSha256 -ceq 'CF3B4223DD02CE66D8B8559C33658B68B2432236FF18E04317342635CCAA7302') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[31] -and [string]$manifest.resolver -ceq $allowedResolvers[31] -and
    [string]$manifest.candidateSha256 -ceq '0F44B8A6D745D8EFDD676E2A195C671AE3B52F3173ABBC846516398D47A3FB4C' -and
    [string]$manifest.resolverSha256 -ceq 'C641B647C7E7A86049F6E738AB3232BAFD722564975750692EF9BD9C8DE15E27') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[31] -and [string]$manifest.resolver -ceq $allowedResolvers[32] -and
    [string]$manifest.candidateSha256 -ceq '0F44B8A6D745D8EFDD676E2A195C671AE3B52F3173ABBC846516398D47A3FB4C' -and
    [string]$manifest.resolverSha256 -ceq 'E2BB3868414C1F80CEFA1412AA8574FCD4A56E71A0F36324A310E8CE7C4C013A') -or
  ([string]$manifest.candidate -ceq $allowedCandidates[32] -and [string]$manifest.resolver -ceq $allowedResolvers[33] -and
    [string]$manifest.candidateSha256 -ceq '4982982DF0AF83A97620A7D0B22E08720B851403794FF6918F8AFC500DFF00DF' -and
    [string]$manifest.resolverSha256 -ceq '740B191815C90FE953FC0FDCBB6F668873FC7D2ED00A38E72231AF90103AE30D') -or
  ([string]$manifest.candidate -ceq (Join-Path $taskRoot '.codex-temp\leaf-quality-runtime-v4-20261007\index.cjs') -and
    [string]$manifest.resolver -ceq (Join-Path $taskRoot '.codex-temp\leaf-quality-runtime-v4-20261007\resolve-runtime.cjs') -and
    [string]$manifest.candidateSha256 -ceq 'AC1844BE0DFB06B19CBA3CB9EECC6B3599FEC9CADEF1A595FE8176887D6DE4EF' -and
    [string]$manifest.resolverSha256 -ceq '8D21899544FF5F407E1333A85579F26D1EDEC626A9823FD89DCCCF0D0CEEBD93') -or
  ([string]$manifest.candidate -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v3-20261007\index.cjs') -and
    [string]$manifest.resolver -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v3-20261007\resolve-runtime.cjs') -and
    [string]$manifest.candidateSha256 -ceq '069446CEE58F356F85E1D687CA10260ABC945F81734B0758049539AB3AFFD920' -and
    [string]$manifest.resolverSha256 -ceq 'CE2D87A7558FD8425FAC61314383539F2956C9107554FE7395D8014269D89B1F') -or
  ([string]$manifest.candidate -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v4-20261008\index.cjs') -and
    [string]$manifest.resolver -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v4-20261008\resolve-runtime.cjs') -and
    [string]$manifest.candidateSha256 -ceq '069446CEE58F356F85E1D687CA10260ABC945F81734B0758049539AB3AFFD920' -and
    [string]$manifest.resolverSha256 -ceq '9301DFF0BD2505A4965226BE6444934E276197B0AA36E745C797A27E2C94AFF3') -or
  ([string]$manifest.candidate -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v5-20261008\index.cjs') -and
    [string]$manifest.resolver -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v5-20261008\resolve-runtime.cjs') -and
    [string]$manifest.candidateSha256 -ceq '069446CEE58F356F85E1D687CA10260ABC945F81734B0758049539AB3AFFD920' -and
    [string]$manifest.resolverSha256 -ceq '9FEE31C691E0129E088C4593F7F418DC2C4DC73B2625F4BE331D8CFBD7EE33CC') -or
  ([string]$manifest.candidate -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v7-20261008\index.cjs') -and
    [string]$manifest.resolver -ceq (Join-Path $taskRoot '.codex-temp\leaf-whatsapp-completion-backend-v7-20261008\resolve-runtime.cjs') -and
    [string]$manifest.candidateSha256 -ceq '50B4477D8694E3259383ECA73EAA5AA993533ABEA26CFEBD6497CE119181AD2E' -and
    [string]$manifest.resolverSha256 -ceq 'D3B3EA8B50EBAF3957C227DA69DEEB0E8D46DDE8A8BAD19130F93248A72995AA')
if (-not $validPinPair -or
    [string]$manifest.candidateSha256 -notmatch '^[A-F0-9]{64}$' -or
    [string]$manifest.resolverSha256 -notmatch '^[A-F0-9]{64}$') {
  throw 'V5_MANIFEST_CANDIDATE_MISMATCH'
}

$resolverPath = [string]$manifest.resolver
if (-not [IO.Path]::IsPathRooted($FrontendConfigPath)) { throw 'FRONTEND_CONFIG_PATH_REQUIRED' }
$frontendConfigPath = (Resolve-Path -LiteralPath $FrontendConfigPath).Path
$manifestFrontendConfig = (Resolve-Path -LiteralPath ([string]$manifest.frontendConfig)).Path
if ($frontendConfigPath -cne $manifestFrontendConfig) { throw 'FRONTEND_CONFIG_MANIFEST_MISMATCH' }
if (-not $frontendConfigPath.StartsWith($taskRoot + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'FRONTEND_CONFIG_OUTSIDE_TASK'
}
$backendEntryPath = Join-Path $taskRoot 'api\server\index.js'
$backendWrapperPath = Join-Path $launchRoot 'run-backend-g1b2.ps1'
$frontendWrapperPath = Join-Path $launchRoot 'run-frontend-g1b2.ps1'
$ownershipHelper = Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-runtime-20261006-v2\ownership.ps1'
$ownershipHelperHash = '8827A6C8F99C4694F8FBE7970301DDEFC512B8FD443AC6058C2E6B7B6385246F'
if ((Get-FileHash -LiteralPath $ownershipHelper -Algorithm SHA256).Hash -cne $ownershipHelperHash) {
  throw 'LEAF_OWNERSHIP_HELPER_HASH_MISMATCH'
}

if ($CheckOnly) {
  Write-Output 'V5_STOP_MANIFEST_VALIDATED_NOT_STOPPED'
  return
}

function Get-OwnedProcess([int]$processId, [long]$expectedCreationTicks, [string]$label, [string[]]$requiredFragments) {
  if ($processId -le 0) {
    if ($manifest.status -ceq 'cleanup_failed') { return $null }
    throw "MANIFEST_PROCESS_ID_REQUIRED:$label"
  }
  if ($expectedCreationTicks -le 0) { throw "MANIFEST_PROCESS_CREATION_REQUIRED:$label" }
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $processId" -ErrorAction Stop
  if ($null -eq $process) {
    Write-Information ($label + '_pid=' + $processId + ' already_absent') -InformationAction Continue
    return $null
  }

  $creationTime = ([DateTime]$process.CreationDate).ToUniversalTime()
  if ($creationTime.Ticks -ne $expectedCreationTicks) {
    throw ('CREATION_TIME_MISMATCH:{0}:{1}:{2}:{3}' -f $label, $processId, $creationTime.ToString('o'), $expectedCreationTicks)
  }

  foreach ($fragment in $requiredFragments) {
    if ([string]::IsNullOrWhiteSpace($process.CommandLine) -or $process.CommandLine.IndexOf($fragment, [System.StringComparison]::OrdinalIgnoreCase) -lt 0) {
      throw ('OWNERSHIP_MISMATCH:{0}:{1}:{2}' -f $label, $processId, $fragment)
    }
  }

  return $process
}

$backendChild = Get-OwnedProcess $manifest.backendPid $manifest.backendCreationTicks 'backend_child' @($resolverPath, $backendEntryPath)
$frontendChild = Get-OwnedProcess $manifest.frontendPid $manifest.frontendCreationTicks 'frontend_child' @($frontendConfigPath)
$backendWrapper = Get-OwnedProcess $manifest.backendWrapperPid $manifest.backendWrapperCreationTicks 'backend_wrapper' @($backendWrapperPath)
$frontendWrapper = Get-OwnedProcess $manifest.frontendWrapperPid $manifest.frontendWrapperCreationTicks 'frontend_wrapper' @($frontendWrapperPath)
if ($null -ne $backendChild -and $backendChild.ParentProcessId -ne $manifest.backendWrapperPid) {
  throw 'BACKEND_PARENT_CHILD_OWNERSHIP_MISMATCH'
}
if ($null -ne $frontendChild -and $frontendChild.ParentProcessId -ne $manifest.frontendWrapperPid) {
  throw 'FRONTEND_PARENT_CHILD_OWNERSHIP_MISMATCH'
}
. $ownershipHelper
$whatsAppExecutable = Join-Path $taskRoot '.codex-temp\leaf-personal-whatsapp-wacli-v0.20.0\bin\wacli.exe'
$whatsAppExecutableHash = '03E1ED5F03067ED314966E6F1FA782F1B6F4581D0FEA4B722E1585872306CFFB'
Stop-LeafOwnedBackend $manifest $manifestPath $resolverPath $backendEntryPath $whatsAppExecutable $whatsAppExecutableHash

foreach ($target in @(
  @{ process = $frontendChild; label = 'frontend_child' },
  @{ process = $backendWrapper; label = 'backend_wrapper' },
  @{ process = $frontendWrapper; label = 'frontend_wrapper' }
)) {
  if ($null -ne $target.process) {
    $current = Get-CimInstance Win32_Process -Filter "ProcessId = $($target.process.ProcessId)" -ErrorAction Stop
    if ($null -eq $current) { continue }
    Assert-LeafProcessIdentity $current ([DateTime]$target.process.CreationDate).ToUniversalTime().Ticks $target.process.ExecutablePath $target.process.ParentProcessId
    $handle = Get-LeafProcessHandle $current
    try {
      if (-not $handle.HasExited) { $handle.Kill() }
      if (-not $handle.WaitForExit(5000)) { throw "PROCESS_STILL_ALIVE:$($target.label)" }
    } finally { $handle.Dispose() }
    Write-Output "$($target.label)_pid=$($target.process.ProcessId) stopped"
  }
}

Start-Sleep -Milliseconds 500
foreach ($port in @(33080, 33090)) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) {
    throw "PORT_STILL_BOUND:$port"
  }
}

$manifest | Add-Member -NotePropertyName status -NotePropertyValue 'stopped' -Force
$manifest | Add-Member -NotePropertyName stoppedAt -NotePropertyValue ((Get-Date).ToUniversalTime().ToString('o')) -Force
$manifest | Add-Member -NotePropertyName retention -NotePropertyValue 'stopped by manifest-owned cleanup; restart only through start-g1b2-v5.ps1' -Force
$manifest | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $manifestPath -Encoding utf8
Write-Output "manifest=$manifestPath"
