// Edge Function: assistente-ia. Requer o secret GEMINI_API_KEY (supabase secrets set GEMINI_API_KEY=...).
import {createClient} from "https://esm.sh/@supabase/supabase-js@2.45.4";
const cors={"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, x-client-info, apikey, content-type","Access-Control-Allow-Methods":"POST, OPTIONS"};
const J=(b:unknown,s=200)=>new Response(JSON.stringify(b),{status:s,headers:{...cors,"Content-Type":"application/json"}});
const S={type:"STRING"};
const TOOLS=[{functionDeclarations:[
{name:"consultar_agenda",description:"Lista compromissos do usuário entre duas datas ISO 8601.",parameters:{type:"OBJECT",properties:{inicio:S,fim:S},required:["inicio","fim"]}},
{name:"consultar_tarefas",description:"Lista tarefas do usuário. status opcional: pendente, em_andamento, concluida ou cancelada.",parameters:{type:"OBJECT",properties:{status:S}}},
{name:"consultar_financas",description:"Carteiras, categorias e movimentações de um mês (YYYY-MM).",parameters:{type:"OBJECT",properties:{mes_ano:S}}},
{name:"propor_mutacao",description:"Propõe criar, atualizar ou excluir. NUNCA executa: o usuário confirma na tela.",parameters:{type:"OBJECT",properties:{entidade:{type:"STRING",description:"compromisso, tarefa ou movimentacao"},operacao:{type:"STRING",description:"criar, atualizar ou excluir"},resumo:{type:"STRING",description:"O que será feito, em português"},id:{type:"STRING",description:"UUID do registro (atualizar/excluir)"},dados:{type:"OBJECT",description:"Campos do registro",properties:{titulo:S,descricao:S,local:S,inicio:S,fim:S,dia_inteiro:{type:"BOOLEAN"},status:S,prioridade:S,prazo:S,tipo:S,valor:{type:"NUMBER"},data_competencia:S,data_vencimento:S,carteira_id:S,categoria_id:S}}},required:["entidade","operacao","resumo"]}}
]}];
Deno.serve(async(req)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:cors});
 try{
  const key=Deno.env.get("GEMINI_API_KEY");if(!key)return J({error:"GEMINI_API_KEY não configurada nos Secrets do Supabase."},500);
  const auth=req.headers.get("Authorization");if(!auth)return J({error:"Não autenticado"},401);
  const sb=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_ANON_KEY")!,{global:{headers:{Authorization:auth}}});
  const{data:{user},error:ae}=await sb.auth.getUser();if(ae||!user)return J({error:"Não autenticado"},401);
  const b=await req.json().catch(()=>({}));const msg=typeof b.mensagem==="string"?b.mensagem.trim().slice(0,2000):"";if(!msg)return J({error:"Mensagem vazia"},400);
  const tz=typeof b.fuso_horario==="string"?b.fuso_horario.slice(0,60):"America/Fortaleza";
  const contents:any[]=(Array.isArray(b.historico)?b.historico:[]).slice(-10).filter((m:any)=>m&&typeof m.conteudo==="string"&&m.conteudo).map((m:any)=>({role:m.papel==="assistant"?"model":"user",parts:[{text:m.conteudo.slice(0,2000)}]}));
  while(contents[0]?.role==="model")contents.shift();
  contents.push({role:"user",parts:[{text:msg}]});
  const system=`Você é o assistente do Agenda Smart. Responda sempre em português do Brasil, de forma curta e objetiva.
Agora: ${new Date().toISOString()} (UTC). Fuso do usuário: ${tz}. Converta horários locais para ISO com o fuso correto.
Nunca invente dados: use as ferramentas consultar_*. Para QUALQUER criação, edição ou exclusão (compromisso, tarefa ou movimentação) use SOMENTE propor_mutacao; o usuário confirma na tela. Peça o que faltar antes de propor.
Valores válidos: compromisso.status agendado|concluido|cancelado; tarefa.status pendente|em_andamento|concluida|cancelada; tarefa.prioridade baixa|media|alta|urgente; movimentacao.tipo receita|despesa|transferencia; movimentacao.status pago|pendente; valor sempre positivo; datas YYYY-MM-DD; compromisso exige titulo, inicio e fim em ISO.
Para registrar movimentação, consulte antes as finanças para usar carteira_id e categoria_id reais.`;
  const call=async()=>{const r=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",{method:"POST",headers:{"Content-Type":"application/json","x-goog-api-key":key},body:JSON.stringify({systemInstruction:{parts:[{text:system}]},contents,tools:TOOLS})});
   const j=await r.json();if(!r.ok){console.error("Gemini",r.status,JSON.stringify(j).slice(0,500));throw new Error(r.status===429?"Limite gratuito do Gemini atingido. Tente de novo em alguns minutos.":"O Gemini recusou a requisição ("+r.status+").")}return j};
  let data=await call(),acao:any=null;
  for(let i=0;i<5;i++){
   const cand=data.candidates?.[0],fn=(cand?.content?.parts||[]).find((p:any)=>p.functionCall)?.functionCall;if(!fn)break;
   const a=fn.args||{};let out:any={};
   if(fn.name==="consultar_agenda"){const{data:r}=await sb.from("compromissos").select("id,titulo,inicio,fim,dia_inteiro,local,status").lt("inicio",String(a.fim)).gt("fim",String(a.inicio)).order("inicio").limit(100);out={compromissos:r||[]}}
   else if(fn.name==="consultar_tarefas"){let q=sb.from("tarefas").select("id,titulo,status,prioridade,prazo").order("prazo",{ascending:true,nullsFirst:false});if(a.status)q=q.eq("status",String(a.status));const{data:r}=await q.limit(50);out={tarefas:r||[]}}
   else if(fn.name==="consultar_financas"){const mes=/^\d{4}-\d{2}$/.test(a.mes_ano||"")?a.mes_ano:new Date().toISOString().slice(0,7);const[y,m]=mes.split("-").map(Number);const prox=new Date(Date.UTC(y,m,1)).toISOString().slice(0,10);
    const[c,ct,mv]=await Promise.all([sb.from("carteiras").select("id,nome,tipo,saldo_inicial"),sb.from("categorias_item").select("id,nome,escopo"),sb.from("movimentacoes").select("id,tipo,descricao,valor,data_competencia,data_vencimento,status,carteira_id,categoria_id").gte("data_competencia",mes+"-01").lt("data_competencia",prox).limit(200)]);
    out={mes,carteiras:c.data||[],categorias:ct.data||[],movimentacoes:mv.data||[]}}
   else if(fn.name==="propor_mutacao"){acao=a;out={status:"aguardando_confirmacao_usuario",mensagem:"Proposta registrada. Peça ao usuário para confirmar no cartão exibido."}}
   contents.push(cand.content,{role:"user",parts:[{functionResponse:{name:fn.name,response:out}}]});
   data=await call();
  }
  const texto=(data.candidates?.[0]?.content?.parts||[]).map((p:any)=>p.text||"").join("")||(acao?`Preparei a ação: **${acao.resumo}**. Confirme abaixo para aplicar.`:"Não consegui processar sua solicitação.");
  return J({resposta:texto,acao_pendente:acao});
 }catch(err){return J({error:err instanceof Error?err.message:"Erro inesperado"},502)}
});
