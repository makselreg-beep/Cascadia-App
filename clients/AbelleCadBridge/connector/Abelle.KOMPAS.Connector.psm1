# Abelle KOMPAS Connector v0.1.1 — Windows PowerShell 5.1
$ErrorActionPreference='Stop'
$script:Connector=@{Initialized=$false;TypeLibraryPath='';ProgId='Kompas.Application.7'}
function Resolve-AbelleKOMPASTypeLibrary {
 [CmdletBinding()]param([string]$TypeLibraryPath)
 if($TypeLibraryPath){if(!(Test-Path -LiteralPath $TypeLibraryPath -PathType Leaf)){throw "TLB not found: $TypeLibraryPath"};return (Resolve-Path -LiteralPath $TypeLibraryPath).Path}
 if($env:ABELLE_KOMPAS_TLB){if(!(Test-Path -LiteralPath $env:ABELLE_KOMPAS_TLB -PathType Leaf)){throw "ABELLE_KOMPAS_TLB not found: $env:ABELLE_KOMPAS_TLB"};return (Resolve-Path -LiteralPath $env:ABELLE_KOMPAS_TLB).Path}
 $c=@();if($env:ProgramFiles){$c+=Join-Path $env:ProgramFiles 'ASCON\KOMPAS-3D v21\Bin\kAPI7.tlb'};if(${env:ProgramFiles(x86)}){$c+=Join-Path ${env:ProgramFiles(x86)} 'ASCON\KOMPAS-3D v21\Bin\kAPI7.tlb'}
 $found=@($c|Where-Object {Test-Path -LiteralPath $_ -PathType Leaf}|Select-Object -Unique);if($found.Count -eq 1){return $found[0]};if($found.Count -gt 1){throw 'Several KOMPAS Bin TLB files found; pass -TypeLibraryPath.'};throw 'Local kAPI7.tlb not found. Pass -TypeLibraryPath or set ABELLE_KOMPAS_TLB.'
}
function Initialize-AbelleKOMPASConnector {
 [CmdletBinding()]param([string]$TypeLibraryPath,[string]$ProgId='Kompas.Application.7')
 $tlb=Resolve-AbelleKOMPASTypeLibrary $TypeLibraryPath;$helper=Join-Path $PSScriptRoot 'EmbodimentInterop.cs';if(!(Test-Path -LiteralPath $helper)){throw "Missing helper: $helper"}
 if(!('AbelleEmbodimentInterop' -as [type])){Add-Type -Path $helper};$inspector=Join-Path $PSScriptRoot 'ApiIntrospection.cs';if(!(Test-Path -LiteralPath $inspector)){throw "Missing API inspector: $inspector"};if(!('AbelleKOMPASApiInspector' -as [type])){Add-Type -Path $inspector};[AbelleEmbodimentInterop]::Initialize($tlb)
 $script:Connector.Initialized=$true;$script:Connector.TypeLibraryPath=$tlb;$script:Connector.ProgId=$ProgId
 [pscustomobject]@{Initialized=$true;ProgId=$ProgId;TypeLibraryPath=$tlb;TypeLibraryBundledWithAbelle=$false;AccessMode='ReadOnly'}
}
function Get-AbelleKOMPASValue {param($Object,[string]$Name) try{$v=$Object.$Name;if($null -ne $v){return [string]$v}}catch{};return ''}
function Get-AbelleKOMPASFlag {param($Object,[string]$Name) try{$v=$Object.$Name;if($null -eq $v){return 'UNKNOWN'};if($v -is [bool]){if($v){return 'TRUE'}else{return 'FALSE'}};if($v -is [ValueType] -and $v -in @(0,1,-1)){if($v -eq 0){return 'FALSE'}else{return 'TRUE'}};$s=[string]$v;if($s -match '^(?i:true|yes)$'){return 'TRUE'};if($s -match '^(?i:false|no)$'){return 'FALSE'}}catch{};return 'UNKNOWN'}
function Get-AbelleKOMPASEmbodiment {param($Part,[int]$Depth)
 if(!$script:Connector.Initialized){throw 'Initialize-AbelleKOMPASConnector must be called first.'}
 $c=[int][AbelleEmbodimentInterop]::Get($Part,'EmbodimentCount');$i=[int][AbelleEmbodimentInterop]::Get($Part,'CurrentEmbodimentIndex')
 if($c -eq 0 -and $i -eq -1){return [pscustomobject]@{State='implicit-default';Index=0;Count=1;AdditionalNumber='';RawIndex=-1;RawCount=0}}
 if($c -lt 1 -or $i -lt 0 -or $i -ge $c){throw "Invalid embodiment index/count: $i / $c"}
 $a='';if($Depth -gt 0){try{$a=[string][AbelleEmbodimentInterop]::Get($Part,'EmbodimentAdditionalNumber')}catch{$a='<READ ERROR: '+$_.Exception.Message+'>'}}
 [pscustomobject]@{State='explicit';Index=$i;Count=$c;AdditionalNumber=$a;RawIndex=$i;RawCount=$c}
}
function Get-AbelleKOMPASParts {param($Part) try{$p=$Part.Parts;if($null -eq $p){return [pscustomobject]@{Parts=$null;Count=0;Error='Parts collection is null'}};$n=$p.Count;if($null -eq $n -or $n -is [array]){throw 'Parts.Count absent or ambiguous'};$count=[int]$n;if($count -lt 0 -or [double]$n -ne $count){throw 'Invalid Parts.Count'};return [pscustomobject]@{Parts=$p;Count=$count;Error=''}}catch{return [pscustomobject]@{Parts=$null;Count=0;Error=$_.Exception.Message}}}
function Get-AbelleKOMPASDocumentKey {param([string]$FileName,[string]$IsLocal,[string]$ParentKey,[string]$Position)
 if(!$FileName){return [pscustomobject]@{Key="UNKNOWN|$Position";Kind='Unknown'}}
 if($IsLocal -eq 'TRUE' -or $FileName.StartsWith('>')){return [pscustomobject]@{Key=('LOCAL|'+$ParentKey+'|'+$FileName.ToUpperInvariant());Kind='Local'}}
 try{if([IO.Path]::IsPathRooted($FileName)){$p=[IO.Path]::GetFullPath($FileName).TrimEnd('\').ToUpperInvariant();return [pscustomobject]@{Key="FILE|$p";Kind='Physical'}}}catch{}
 [pscustomobject]@{Key=('UNRESOLVED|'+$FileName.ToUpperInvariant());Kind='Unresolved'}
}

function Get-AbelleKOMPASApiInventory {
 [CmdletBinding()]param($Application,$Document,$TopPart)
 if(!$script:Connector.Initialized){throw 'Initialize-AbelleKOMPASConnector must be called first.'}
 if(!$Application){$Application=[Runtime.InteropServices.Marshal]::GetActiveObject($script:Connector.ProgId)}
 if(!$Document){$Document=$Application.ActiveDocument}
 if(!$Document){throw 'No active KOMPAS document'}
 if(!$TopPart){$TopPart=$Document.TopPart}
 $tlb=[AbelleKOMPASApiInspector]::DescribeTypeLibrary($script:Connector.TypeLibraryPath,'IEmbodimentsManager')
 $dispatches=[ordered]@{
  ActiveDocument=[AbelleKOMPASApiInspector]::DescribeDispatch($Document)
  TopPart=[AbelleKOMPASApiInspector]::DescribeDispatch($TopPart)
  SampleChild=$null
 }
 try{$parts=$TopPart.Parts;if($null -ne $parts -and [int]$parts.Count -gt 0){$sample=$parts.Part(0);$dispatches.SampleChild=[AbelleKOMPASApiInspector]::DescribeDispatch($sample)}}catch{$dispatches.SampleChild=[pscustomobject]@{Available=$false;Reason=$_.Exception.Message}}
 $candidates=New-Object System.Collections.ArrayList
 $scopeMembers=@(
  [pscustomobject]@{Scope='IEmbodimentsManager';Members=@($tlb.TargetInterface.Members)},
  [pscustomobject]@{Scope='ActiveDocument';Members=@($dispatches.ActiveDocument.Members)},
  [pscustomobject]@{Scope='TopPart';Members=@($dispatches.TopPart.Members)},
  [pscustomobject]@{Scope='SampleChild';Members=@($dispatches.SampleChild.Members)}
 )
 foreach($scope in $scopeMembers){foreach($member in $scope.Members){if([string]$member.Name -match '(?i)(embod|placement|transform|matrix|position|location|coordinate|rotation|translation|origin|id|guid|uuid|persistent|unique|identifier|reference|document|filename)'){[void]$candidates.Add([pscustomobject]@{Scope=$scope.Scope;Name=$member.Name;InvokeKind=$member.InvokeKind;ParameterCount=$member.ParameterCount;ParameterNames=($member.ParameterNames -join ',');ParameterVarTypes=($member.ParameterVarTypes -join ',')})}}}
 [pscustomobject][ordered]@{
  ReadOnly=$true
  MethodsInvoked=$false
  TypeLibrary=[pscustomobject]@{Path=$script:Connector.TypeLibraryPath;InterfaceNames=@($tlb.InterfaceNames)}
  EmbodimentManager=$tlb.TargetInterface
  DispatchInterfaces=[pscustomobject]$dispatches
  CandidateMembers=@($candidates.ToArray())
  Interpretation='Member inventory only. No setter, method, embodiment switch, geometry read, document edit or save was performed.'
 }
}
function Get-AbelleKOMPASFileMetadata {
 param([string]$FileName,[switch]$SkipHash)
 if(!$FileName){return [pscustomobject]@{Status='no-path';Exists=$false;LengthBytes=$null;LastWriteTimeUtc='';Sha256='';Error='Empty file path'}}
 try{$f=New-Object System.IO.FileInfo($FileName);if(!$f.Exists){return [pscustomobject]@{Status='missing';Exists=$false;LengthBytes=$null;LastWriteTimeUtc='';Sha256='';Error='File does not exist at the recorded path'}}
  $hash='';$status='metadata-only';$err=''
  if(!$SkipHash){$stream=$null;$sha=$null;try{$stream=[IO.File]::Open($f.FullName,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete));$sha=[Security.Cryptography.SHA256]::Create();$bytes=$sha.ComputeHash($stream);$hash=([BitConverter]::ToString($bytes)).Replace('-','');$status='hashed'}catch{$status='hash-error';$err=$_.Exception.Message}finally{if($sha){$sha.Dispose()};if($stream){$stream.Dispose()}}}
  return [pscustomobject]@{Status=$status;Exists=$true;LengthBytes=[long]$f.Length;LastWriteTimeUtc=$f.LastWriteTimeUtc.ToString('o');Sha256=$hash;Error=$err}
 }catch{return [pscustomobject]@{Status='metadata-error';Exists=$false;LengthBytes=$null;LastWriteTimeUtc='';Sha256='';Error=$_.Exception.Message}}
}

function Get-AbelleKOMPASAssemblySnapshot {
 [CmdletBinding()]param([int]$MaxDepth=50,[int]$MaxOccurrences=50000,[switch]$SkipFileHashes,[switch]$SkipApiInventory)
 if(!$script:Connector.Initialized){throw 'Initialize-AbelleKOMPASConnector must be called first.'}
 $app=[Runtime.InteropServices.Marshal]::GetActiveObject($script:Connector.ProgId);$doc=$app.ActiveDocument;if($null -eq $doc){throw 'No active KOMPAS document'};if([int]$doc.DocumentType -ne 5){throw "Active document type $($doc.DocumentType), expected Assembly (5)"};$top=$doc.TopPart;if($null -eq $top){throw 'TopPart is null'}
 $rows=New-Object System.Collections.ArrayList;$errs=New-Object System.Collections.ArrayList;$state=@{Visited=0;DepthLimit=$false;OccurrenceLimit=$false}
 $walk=$null;$walk={param($part,[string]$pos,[string]$parent,[int]$depth,$parentRow)
  if($depth -gt $MaxDepth){$state.DepthLimit=$true;[void]$errs.Add([pscustomobject]@{Position=$pos;ErrorType='MaxDepth';Message="MaxDepth $MaxDepth reached"});return}
  if($state.Visited -ge $MaxOccurrences){$state.OccurrenceLimit=$true;return};$state.Visited++
  $file=Get-AbelleKOMPASValue $part 'FileName';$local=Get-AbelleKOMPASFlag $part 'IsLocal';$parentKey='';$parentEmb='';if($parentRow){$parentKey=[string]$parentRow.DocumentKey;$parentEmb=[string]$parentRow.EmbodimentIndex}
  $identity=Get-AbelleKOMPASDocumentKey $file $local $parentKey $pos;$emb=$null;$embError='';try{$emb=Get-AbelleKOMPASEmbodiment $part $depth}catch{$embError=$_.Exception.Message};$parts=Get-AbelleKOMPASParts $part
  $row=[pscustomobject][ordered]@{OccurrenceId=$pos;Position=$pos;ParentPosition=$parent;Depth=$depth;ParentDocumentKey=$parentKey;ParentEmbodimentIndex=$parentEmb;Name=(Get-AbelleKOMPASValue $part 'Name');Marking=(Get-AbelleKOMPASValue $part 'Marking');FileName=$file;DocumentKey=$identity.Key;DocumentKind=$identity.Kind;Standard=(Get-AbelleKOMPASFlag $part 'Standard');IsLocal=$local;IsLayoutGeometry=(Get-AbelleKOMPASFlag $part 'IsLayoutGeometry');UseDummy=(Get-AbelleKOMPASFlag $part 'UseDummy');IsBillet=(Get-AbelleKOMPASFlag $part 'IsBillet');Detail=(Get-AbelleKOMPASFlag $part 'Detail');RevealComposition=(Get-AbelleKOMPASFlag $part 'RevealComposition');CreateSpcObjects=(Get-AbelleKOMPASValue $part 'CreateSpcObjects');DummyFileName=(Get-AbelleKOMPASValue $part 'DummyFileName');PartsCount=$parts.Count;PartsReadError=$parts.Error;Mass=(Get-AbelleKOMPASValue $part 'Mass');Density=(Get-AbelleKOMPASValue $part 'Density');EmbodimentState=$(if($emb){$emb.State}else{'unknown'});EmbodimentIndex=$(if($emb){$emb.Index}else{''});EmbodimentCount=$(if($emb){$emb.Count}else{''});EmbodimentRawIndex=$(if($emb){$emb.RawIndex}else{''});EmbodimentRawCount=$(if($emb){$emb.RawCount}else{''});EmbodimentAdditionalNumber=$(if($emb){$emb.AdditionalNumber}else{''});EmbodimentError=$embError}
  [void]$rows.Add($row);if($parts.Error){[void]$errs.Add([pscustomobject]@{Position=$pos;ErrorType='PartsCollection';Message=$parts.Error})}
  if($depth -ge $MaxDepth){if($parts.Count -gt 0){$state.DepthLimit=$true};return};if(!$parts.Parts -or $parts.Count -eq 0){return}
  for($i=0;$i -lt $parts.Count;$i++){if($state.Visited -ge $MaxOccurrences){$state.OccurrenceLimit=$true;[void]$errs.Add([pscustomobject]@{Position=$pos;ErrorType='MaxOccurrences';Message="MaxOccurrences $MaxOccurrences reached"});return};$childPos=$pos+'.'+$i;try{$child=$parts.Parts.Part($i);if($null -eq $child){throw 'Null child'}}catch{[void]$errs.Add([pscustomobject]@{Position=$childPos;ErrorType='ChildRead';Message=$_.Exception.Message});continue};& $walk $child $childPos $pos ($depth+1) $row}
 }
 & $walk $top '0' '' 0 $null;$all=@($rows.ToArray());$groups=@($all|Group-Object DocumentKey);$docs=New-Object System.Collections.ArrayList;$usage=New-Object System.Collections.ArrayList
 foreach($g in $groups){$gr=@($g.Group);if(!$gr.Count){continue};$first=$gr[0];$ix=@($gr|Where-Object{-not [string]::IsNullOrEmpty([string]$_.EmbodimentIndex)}|Select-Object -ExpandProperty EmbodimentIndex|Sort-Object -Unique);$cnt=@($gr|Where-Object{$_.EmbodimentCount -ne ''}|Select-Object -ExpandProperty EmbodimentCount|Sort-Object -Unique);$marks=@($gr|Where-Object{$_.Marking}|Select-Object -ExpandProperty Marking|Sort-Object -Unique)
  $fileMeta=if($first.DocumentKind -eq 'Physical'){Get-AbelleKOMPASFileMetadata -FileName ([string]$first.FileName) -SkipHash:$SkipFileHashes}else{[pscustomobject]@{Status='not-applicable';Exists=$null;LengthBytes=$null;LastWriteTimeUtc='';Sha256='';Error='Non-physical document'}};[void]$docs.Add([pscustomobject]@{DocumentKey=$g.Name;DocumentKind=$first.DocumentKind;FileName=$first.FileName;OccurrenceCount=$gr.Count;EmbodimentCountValues=($cnt -join ',');ObservedEmbodimentIndices=($ix -join ',');HasMultipleObservedEmbodiments=($ix.Count -gt 1);Markings=($marks -join ' | ');FileMetadataStatus=$fileMeta.Status;FileExists=$fileMeta.Exists;FileLengthBytes=$fileMeta.LengthBytes;FileLastWriteTimeUtc=$fileMeta.LastWriteTimeUtc;FileSha256=$fileMeta.Sha256;FileMetadataError=$fileMeta.Error})
  foreach($ig in @($gr|Group-Object EmbodimentIndex)){$vr=@($ig.Group);[void]$usage.Add([pscustomobject]@{DocumentKey=$g.Name;FileName=$first.FileName;EmbodimentIndex=[string]$ig.Name;OccurrenceCount=$vr.Count;Positions=(@($vr|Select-Object -ExpandProperty Position|Sort-Object)-join ',');Markings=(@($vr|Where-Object{$_.Marking}|Select-Object -ExpandProperty Marking|Sort-Object -Unique)-join ' | ')})}
 }
 $docRows=@($docs.ToArray()|Sort-Object @{Expression='OccurrenceCount';Descending=$true},FileName);$usageRows=@($usage.ToArray()|Sort-Object FileName,EmbodimentIndex);$embErr=@($all|Where-Object{$_.EmbodimentError}).Count;$partsErr=@($all|Where-Object{$_.PartsReadError}).Count;$treeComplete=(!$state.DepthLimit -and !$state.OccurrenceLimit -and $errs.Count -eq 0)
 $physicalDocs=@($docRows|Where-Object{$_.DocumentKind -eq 'Physical'});$missingFiles=@($physicalDocs|Where-Object{$_.FileExists -eq $false});$hashErrors=@($physicalDocs|Where-Object{$_.FileMetadataStatus -in @('hash-error','metadata-error')});$hashedFiles=@($physicalDocs|Where-Object{$_.FileMetadataStatus -eq 'hashed'});$apiInventory=$null
 if(!$SkipApiInventory){try{$apiInventory=Get-AbelleKOMPASApiInventory -Application $app -Document $doc -TopPart $top}catch{$apiInventory=[pscustomobject]@{ReadOnly=$true;Available=$false;Error=$_.Exception.Message}}}
 [pscustomobject][ordered]@{Schema='abelle.cad-graph.snapshot/1';GeneratedAt=[DateTime]::Now.ToString('o');Source=[pscustomobject]@{Adapter='Abelle KOMPAS Connector';AdapterVersion='0.2.2-discovery';CadSystem='KOMPAS-3D';ActiveDocument=[string]$doc.PathName;DocumentType=[int]$doc.DocumentType;TypeLibraryPath=$script:Connector.TypeLibraryPath;TypeLibraryBundledWithAbelle=$false};Completeness=[pscustomobject]@{TreeComplete=$treeComplete;MetadataComplete=($treeComplete -and $embErr -eq 0);DepthLimitReached=$state.DepthLimit;OccurrenceLimitReached=$state.OccurrenceLimit};Statistics=[pscustomobject]@{VisitedOccurrences=$state.Visited;RecordedOccurrences=$all.Count;DocumentGroups=$docRows.Count;PhysicalDocumentGroups=$physicalDocs.Count;LocalDocumentGroups=@($docRows|Where-Object{$_.DocumentKind -eq 'Local'}).Count;DocumentsUsedMoreThanOnce=@($docRows|Where-Object{$_.OccurrenceCount -gt 1}).Count;DocumentsWithMultipleObservedEmbodiments=@($docRows|Where-Object{$_.HasMultipleObservedEmbodiments}).Count;LocalComponentOccurrences=@($all|Where-Object{$_.DocumentKind -eq 'Local'}).Count;EmbodimentReadErrors=$embErr;PartsReadErrors=$partsErr;TraversalErrors=$errs.Count};Occurrences=$all;Documents=$docRows;EmbodimentUsage=$usageRows;LocalEntries=@($all|Where-Object{$_.DocumentKind -eq 'Local'});TraversalErrors=@($errs.ToArray());WorkspaceReadiness=[pscustomobject]@{Scope='Original source paths only';PhysicalDocuments=$physicalDocs.Count;ExistingFiles=@($physicalDocs|Where-Object{$_.FileExists -eq $true}).Count;MissingFiles=$missingFiles.Count;HashedFiles=$hashedFiles.Count;HashOrMetadataErrors=$hashErrors.Count;SourceDependencyClosureReady=($missingFiles.Count -eq 0 -and $hashErrors.Count -eq 0);Note='This verifies the source dependency set and fingerprints. It does not copy files, rebind references or prove that a relocated workspace opens.';Missing=$missingFiles};ApiInventory=$apiInventory;EmbodimentEnumeration=[pscustomobject]@{Status='targeted-catalog-probe-available';Script='Get-KOMPASDocumentEmbodimentCatalog.ps1';Reason='A separate opt-in script catalogs all indices for one selected Part/Assembly and restores the original index. Full automatic enumeration across all documents and nested variants is not yet enabled.'};GeometryCapture=[pscustomobject]@{Status='not-captured';Reason='No verified placement/transform contract has been established for this installed KOMPAS type library.'};PersistentCadIdentity=[pscustomobject]@{Status='not-confirmed';Note='File SHA-256 is a content fingerprint, not a persistent KOMPAS object identifier.'};ReadOnly=$true;ScopeNote='Active top-level assembly and currently selected embodiments only. v0.2.2 adds read-only API member discovery and source dependency fingerprints; it does not switch alternative embodiments or modify CAD documents.'}
}
Export-ModuleMember -Function Initialize-AbelleKOMPASConnector,Get-AbelleKOMPASAssemblySnapshot,Get-AbelleKOMPASApiInventory,Resolve-AbelleKOMPASTypeLibrary
