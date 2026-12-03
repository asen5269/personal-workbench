<script setup>
import { ref, watch, onBeforeUnmount } from 'vue'
import { ElMessage, ElDropdown, ElDropdownMenu, ElDropdownItem, ElProgress } from 'element-plus'
import { zipSync } from 'fflate'
import { IconMovie, IconVideo, IconPhoto, IconDownload, IconCopy, IconFolderDown, IconExternalLink, IconCircleCheck, IconMicrophone, IconMusic, IconBook } from '@tabler/icons-vue'
import AppCard from './AppCard.vue'
import AppDialog from './AppDialog.vue'
import VideoPlayer from './VideoPlayer.vue'
import TranscribeDialog from './TranscribeDialog.vue'
import SaveToObsidianDialog from './knowledge/SaveToObsidianDialog.vue'
import { trackIslandDownload } from '../state/island.js'
import '../css/parse-result.css'
const props=defineProps({result:{type:Object,required:true}})
const downloading=ref(false), videoDownloading=ref(false), progressOpen=ref(false), progress=ref({}), downloadError=ref(''), elapsed=ref(0)
const controller=new AbortController()
onBeforeUnmount(()=>controller.abort())
async function taskApi(url,options={}){const response=await fetch(url,{...options,signal:AbortSignal.any([controller.signal,AbortSignal.timeout(15000)])});const data=await response.json();if(!response.ok)throw Error(data.error||'任务请求失败');return data}
async function downloadVideo(quality,index){
  if(videoDownloading.value)return
  videoDownloading.value=true
  let updateIsland
  try{
    let data=props.result
    if(quality==='original'||data.quality_report){
      updateIsland=trackIslandDownload()
      progressOpen.value=true;downloadError.value='';progress.value={stage:'创建下载任务',bytes:0};elapsed.value=0
      const {id}=await taskApi('/api/download-jobs',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({input:data.url,quality})})
      while(!controller.signal.aborted){
        const job=await taskApi('/api/download-jobs/'+id);progress.value=job;elapsed.value=Math.floor((Date.now()-job.started)/1000)
        updateIsland('preparing', job.bytes)
        if(job.status==='failed')throw Error(job.error)
        if(job.status==='done'){data=job.result;break}
        await new Promise(resolve=>setTimeout(resolve,1000))
      }
      if(controller.signal.aborted)return
    }
    const id=data.videos?.[index];if(!id)throw Error('未找到对应视频，请重新解析')
    const a=document.createElement('a');a.href='/api/media/'+id+'?download=video';a.download='video.mp4';document.body.append(a);a.click();a.remove()
    updateIsland?.('ready', progress.value.bytes)
    ElMessage.success('已开始下载')
  }catch(error){if(!controller.signal.aborted){updateIsland?.('failed');downloadError.value=error.message;ElMessage.error(error.message)}}finally{if(controller.signal.aborted)updateIsland?.('closed');videoDownloading.value=false}
}
async function copyLink(){try{await navigator.clipboard.writeText(props.result.url);ElMessage.success('作品链接已复制')}catch{ElMessage.error('复制失败，请从原作品页面复制')}}
async function downloadAll(){downloading.value=true;try{const files={};for(const [kind,ext] of [['videos','mp4'],['images','jpg']])for(const [i,id] of (props.result[kind]||[]).entries()){const r=await fetch('/api/media/'+id);if(!r.ok)throw Error();files[`${kind}-${i+1}.${ext}`]=new Uint8Array(await r.arrayBuffer())}const url=URL.createObjectURL(new Blob([zipSync(files,{level:0})],{type:'application/zip'}));const a=document.createElement('a');a.href=url;a.download='作品素材.zip';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);ElMessage.success('素材已打包')}catch{ElMessage.error('下载失败，请重试')}finally{downloading.value=false}}
const transcribeOpen=ref(false),transcribeId=ref(''),transcribeIndex=ref(0)
// 已经提取过字幕的视频（后端自动存在这条解析历史里，重新打开历史记录时还在）
const transcribed=ref(new Set(props.result.transcribed||[]))
watch(()=>props.result,value=>{transcribed.value=new Set(value.transcribed||[])})
function openSubtitles(id,index){transcribeId.value=id;transcribeIndex.value=index;transcribeOpen.value=true}
// 字幕弹窗开着时刷新页面：解析记录恢复后，把弹窗也打开到同一个视频（字幕已保存，或转写任务还在跑）
const OPEN_KEY='workbench-transcribe-open'
watch(transcribeOpen,open=>{try{open&&props.result.history_id!=null?sessionStorage.setItem(OPEN_KEY,JSON.stringify({historyId:props.result.history_id,index:transcribeIndex.value})):sessionStorage.removeItem(OPEN_KEY)}catch{}})
try{const last=JSON.parse(sessionStorage.getItem(OPEN_KEY)||'null'),id=props.result.videos?.[last?.index];if(last&&last.historyId===props.result.history_id&&id)openSubtitles(id,last.index)}catch{}
const audioBusy=ref('')
// 提取音频：把视频里的音轨抽成 m4a 下载；远程素材要边下边抽，所以按钮上显示进行中的状态
async function extractAudio(id){
  if(audioBusy.value)return
  audioBusy.value=id
  const name=(props.result.title||'音频').replace(/#\S+/g,'').trim().slice(0,40)||'音频'
  try{
    const response=await fetch('/api/extract-audio',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mediaId:id,name}),signal:controller.signal})
    if(!response.ok)throw Error((await response.json().catch(()=>({}))).error||'提取音频失败')
    const url=URL.createObjectURL(await response.blob())
    const a=document.createElement('a');a.href=url;a.download=name+'.m4a';document.body.append(a);a.click();a.remove()
    setTimeout(()=>URL.revokeObjectURL(url),10000)
    ElMessage.success('音频已提取')
  }catch(error){if(!controller.signal.aborted)ElMessage.error(error.message)}finally{audioBusy.value=''}
}

const PLATFORM_NAMES={douyin:'抖音',xiaohongshu:'小红书',bilibili:'B站',kuaishou:'快手',youtube:'YouTube',tiktok:'TikTok',x:'X'}
const obsidianOpen=ref(false),obsidianLoading=ref(false),obsidianTitle=ref(''),obsidianContent=ref('')
async function openSaveToObsidian(){
  if(obsidianLoading.value)return
  obsidianLoading.value=true
  try{
    const r=props.result||{}
    const plat=PLATFORM_NAMES[r.platform]||r.platform||'自媒体'
    const rawTitle=(r.title||'未命名作品').replace(/\s+/g,' ').trim()
    const cleanTitle=rawTitle.replace(/#\S+/g,'').trim().slice(0,60)||rawTitle.slice(0,60)
    const hashTags=[...new Set((rawTitle+' '+(r.content||'')).match(/#([^\s#]{1,24})/g)?.map(s=>s.slice(1))||[])]
    const tags=['自媒体素材',plat,...hashTags].slice(0,8)
    const now=new Date().toLocaleString('zh-CN',{hour12:false})
    const fm=[
      '---',
      `title: "${cleanTitle.replace(/"/g,'\\"')}"`,
      `platform: ${plat}`,
      r.author?`author: "${String(r.author).replace(/"/g,'\\"')}"`:null,
      r.url?`source: ${r.url}`:null,
      `archived: ${now}`,
      `tags: [${tags.join(', ')}]`,
      '---',
    ].filter(Boolean).join('\n')
    const metaLine=[r.author?`作者：${r.author}`:'',`平台：${plat}`,r.url?`[打开原链接](${r.url})`:''].filter(Boolean).join(' ｜ ')
    const sections=[fm,'',`# ${cleanTitle}`,'',metaLine?`> ${metaLine}`:'']
    if(r.content&&r.content.trim()){sections.push('','## 作品文案','',r.content.trim())}
    else if(rawTitle){sections.push('','## 原始标题','',rawTitle)}
    sections.push('','## 素材概况','',`- 视频：${r.videos?.length||0} 个`,`- 图片：${r.images?.length||0} 张`)
    // 若已提取过字幕，自动拉取并附带进 Obsidian 笔记
    if(r.history_id!=null&&transcribed.value.size){
      for(const idx of [...transcribed.value].sort((a,b)=>a-b)){
        try{
          const resp=await fetch(`/api/transcribe/saved/${r.history_id}/${idx}`)
          if(!resp.ok)continue
          const data=await resp.json()
          const lines=data?.result?.lines||[]
          if(lines.length){
            const text=lines.map(l=>l.text).join('').replace(/([。？！])/g,'$1\n').trim()
            sections.push('',`## 字幕文稿${transcribed.value.size>1?'（视频 '+(idx+1)+'）':''}`,'',text)
          }
        }catch{}
      }
    }
    obsidianTitle.value=cleanTitle
    obsidianContent.value=sections.filter(s=>s!==null&&s!==undefined).join('\n').replace(/\n{3,}/g,'\n\n').trim()+'\n'
    obsidianOpen.value=true
  }finally{obsidianLoading.value=false}
}
</script>
<template>
  <div class="parsed-result">
    <AppCard class="parsed-summary"><div class="parsed-summary-top"><span class="parsed-symbol"><IconMovie :size="21"/></span><div><h2>解析结果</h2><p>作品素材 · 已获取 {{result.videos?.length||0}} 个视频、{{result.images?.length||0}} 张图片<span v-if="result.quality_report?.selected"> · {{result.quality_report.selected.measured.width}} × {{result.quality_report.selected.measured.height}} · {{result.quality_report.partial?'本次探测最高可用':'最高可用画质'}}</span></p></div><el-tag class="parsed-success" effect="light" round><IconCircleCheck :size="13"/>解析成功</el-tag></div><div class="parsed-description"><h3>{{result.title||'未获取到作品标题'}}</h3><p v-if="result.content&&result.content!==result.title">{{result.content}}</p><div class="parsed-summary-bottom"><div><el-tag size="small">视频 {{result.videos?.length||0}}</el-tag><el-tag size="small">图片 {{result.images?.length||0}}</el-tag></div><div style="display:flex;align-items:center;gap:10px"><el-button size="small" plain :loading="obsidianLoading" @click="openSaveToObsidian"><IconBook v-if="!obsidianLoading" :size="14"/>存入 Obsidian</el-button><el-link v-if="result.url" :href="result.url" target="_blank" rel="noreferrer" type="primary"><IconExternalLink :size="14"/>打开原作品</el-link></div></div></div></AppCard>
    <el-alert v-for="w in result.warnings" :key="w" :title="w" type="warning" :closable="false"/>
    <div class="parsed-columns" :class="{'images-only':!result.videos?.length}">
      <AppCard v-if="result.videos?.length" class="parsed-video-panel"><div class="parsed-panel-title"><h3><IconVideo :size="18"/>视频预览</h3><el-tag size="small">{{result.videos.length}} 个</el-tag></div><div v-for="(id,i) in result.videos" :key="id" class="parsed-video-item"><VideoPlayer :src="'/api/media/'+id"/><div class="parsed-video-footer"><span>视频素材 · MP4 {{result.videos.length>1?'· '+(i+1):''}}</span><el-button :loading="audioBusy===id" :disabled="!!audioBusy&&audioBusy!==id" @click="extractAudio(id)"><IconMusic v-if="audioBusy!==id" :size="16"/>提取音频</el-button><el-button :class="{'is-extracted':transcribed.has(i)}" :title="transcribed.has(i)?'已提取，字幕保存在这条解析历史里':''" @click="openSubtitles(id,i)"><IconMicrophone :size="16"/>提取字幕<IconCircleCheck v-if="transcribed.has(i)" :size="14" class="parsed-extracted-mark" aria-label="已提取"/></el-button><ElDropdown trigger="click" :disabled="videoDownloading" @command="downloadVideo($event,i)"><el-button type="primary" :loading="videoDownloading"><IconDownload :size="16"/>{{videoDownloading?'准备下载…':'下载视频'}}</el-button><template #dropdown><ElDropdownMenu><ElDropdownItem command="standard">默认画质</ElDropdownItem><ElDropdownItem command="original">原画质（最高可用）</ElDropdownItem></ElDropdownMenu></template></ElDropdown></div></div></AppCard>
      <AppCard class="parsed-assets-panel"><div class="parsed-panel-title"><h3><IconPhoto :size="18"/>图片素材</h3><el-tag size="small">{{result.images?.length||0}} 张</el-tag></div><div class="parsed-image-grid"><div v-for="(id,i) in result.images" :key="id" class="parsed-image-item"><a :href="'/api/media/'+id" target="_blank" rel="noreferrer" :aria-label="'预览图片 '+(i+1)"><img :src="'/api/media/'+id" :alt="'作品图片 '+(i+1)"/></a><div class="parsed-image-footer"><span>{{result.images.length===1?'封面图片':'图片 '+(i+1)}}</span><el-button tag="a" size="small" :href="'/api/media/'+id+'?download=image'" download><IconDownload :size="14"/>下载</el-button></div></div></div><p v-if="!result.images?.length" class="parsed-no-images">暂无图片素材</p><div class="parsed-asset-actions"><h4>素材操作</h4><el-button v-if="result.url" text @click="copyLink"><IconCopy :size="16"/>复制作品链接</el-button><el-button text :loading="downloading" :disabled="!result.videos?.length&&!result.images?.length" @click="downloadAll"><IconFolderDown :size="16"/>批量下载素材</el-button></div></AppCard>
    </div>
    <TranscribeDialog v-model="transcribeOpen" :source="transcribeId?{mediaId:transcribeId}:null" :title="result.title||''" :history-id="result.history_id" :video-index="transcribeIndex" :saved="transcribed.has(transcribeIndex)" @saved="transcribed=new Set([...transcribed,transcribeIndex])"/>
    <SaveToObsidianDialog v-model="obsidianOpen" :default-title="obsidianTitle" default-dir="自媒体素材" :default-content="obsidianContent" storage-key="parse" />
    <AppDialog v-model="progressOpen" title="准备视频下载" :width="480" :show-close="!videoDownloading" :close-on-press-escape="!videoDownloading"><div class="video-download-progress" role="status" aria-live="polite"><strong>{{downloadError?'准备失败':progress.stage}}</strong><ElProgress :percentage="progress.status==='done'?100:0" :indeterminate="videoDownloading" :show-text="false" :status="downloadError?'exception':progress.status==='done'?'success':undefined"/><p v-if="progress.candidate">画质候选 {{progress.candidate}} / {{progress.candidates}}</p><p>已下载 {{((progress.bytes||0)/1024/1024).toFixed(1)}} MB · 已用时 {{elapsed}} 秒</p><el-alert v-if="downloadError" :title="downloadError" type="error" :closable="false"/><p v-else-if="videoDownloading">正在下载并校验可用画质，请稍候。</p><template v-else><p v-if="progress.result?.quality_report?.selected">实测 {{progress.result.quality_report.selected.measured.width}} × {{progress.result.quality_report.selected.measured.height}} · {{(progress.result.quality_report.selected.measured.video_bit_rate/1000000).toFixed(2)}} Mbps · {{progress.result.quality_report.selected.measured.fps.toFixed(1)}} 帧/秒</p><el-alert v-if="progress.result?.quality_report?.fallback_reason" :title="progress.result.quality_report.fallback_reason" type="warning" :closable="false"/><p>文件已就绪，已交给浏览器下载。</p></template></div><template #footer><el-button :disabled="videoDownloading" @click="progressOpen=false">关闭</el-button></template></AppDialog>
  </div>
</template>
