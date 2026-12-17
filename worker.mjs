const origin = 'https://cyan-waterbird.github.io'
const headers = {'Access-Control-Allow-Origin':origin,'Cache-Control':'no-store'}
const reply = (body,status=200)=>Response.json(body,{status,headers})

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === '/') return reply({service:'WorksLadder',configured:Boolean(env.TMDB_TOKEN)})
    if (url.pathname !== '/tmdb' || request.method !== 'GET') return reply({},404)
    if (request.headers.get('Origin') !== origin) return reply({},403)
    const type = url.searchParams.get('type')
    const q = (url.searchParams.get('q') || '').trim()
    if (!['movie','tv'].includes(type) || q.length > 100) return reply({},400)
    if (!env.TMDB_TOKEN) return reply({},503)
    const {success} = await env.LIMIT.limit({key:request.headers.get('CF-Connecting-IP') || 'unknown'})
    if (!success) return reply({},429)
    const from = url.searchParams.get('from') || ''
    const to = url.searchParams.get('to') || ''
    if ([from,to].some(y=>y&&!/^[1-9]\d{3}$/.test(y)) || (from&&to&&from>to)) return reply({},400)
    const page=Number(url.searchParams.get('page')||1)
    const area=url.searchParams.get('area')||''
    if(!Number.isInteger(page)||page<1||page>500||(area&&!/^[A-Z]{2}$/.test(area)))return reply({},400)
    const order=url.searchParams.get('order')
    const sort=order==='votes'?'vote_count.desc':order==='score'?'vote_average.desc':''
    const path = q ? 'search/'+type : (from||to||area||sort) ? 'discover/'+type : type+'/popular'
    const upstream = new URL('https://api.themoviedb.org/3/'+path)
    upstream.searchParams.set('language','zh-CN')
    upstream.searchParams.set('include_adult','false')
    upstream.searchParams.set('page',page)
    if(sort&&!q)upstream.searchParams.set('sort_by',sort)
    if(area&&!q)upstream.searchParams.set('with_origin_country',area)
    if (q) {
      upstream.searchParams.set('query',q)
      if (from && from===to) upstream.searchParams.set(type==='movie'?'primary_release_year':'first_air_date_year',from)
    } else {
      const field=type==='movie'?'primary_release_date':'first_air_date'
      if(from) upstream.searchParams.set(field+'.gte',from+'-01-01')
      if(to) upstream.searchParams.set(field+'.lte',to+'-12-31')
    }
    const key = new Request(url.origin+'/cache-ratings/'+path+upstream.search+'&area='+area)
    const cache = caches.default
    const hit = await cache.match(key)
    if (hit) return hit
    let stage='credential'
    try {
      const token = env.TMDB_TOKEN.trim().replace(/^["']|["']$/g,'').replace(/^Bearer\s+/i,'').replace(/\s/g,'')
      const auth = {Accept:'application/json'}
      if (/^[a-f0-9]{32}$/i.test(token)) upstream.searchParams.set('api_key',token)
      else if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) auth.Authorization='Bearer '+token
      else return reply({error:'credential_format'},503)
      stage='fetch'
      const res = await fetch(upstream.href,{redirect:'manual',headers:auth})
      if (!res.ok) return reply({upstreamStatus:res.status},res.status===429?429:502)
      stage='decode'
      const data = await res.json()
      let matches=data.results.filter(x=>!x.adult && x.poster_path)
      if(q&&area){
        // Search responses can omit origin_country. Look up movie details with bounded concurrency.
        const queue=matches.filter(x=>!x.origin_country?.length)
        async function resolveOrigin(){
          while(queue.length){
            const x=queue.shift()
            const detail=new URL('https://api.themoviedb.org/3/'+type+'/'+x.id)
            if(!auth.Authorization)detail.searchParams.set('api_key',token)
            const info=await fetch(detail.href,{headers:auth,redirect:'manual'})
            if(info.status===404)continue
            if(!info.ok)throw Error()
            const d=await info.json()
            x.origin_country=d.origin_country?.length?d.origin_country:d.production_countries?.map(c=>c.iso_3166_1)
          }
        }
        await Promise.all(Array.from({length:4},resolveOrigin))
        matches=matches.filter(x=>x.origin_country?.includes(area))
      }
      const results = matches.map(
        ({id,title,name,release_date,first_air_date,vote_average,vote_count,poster_path})=>({id,title,name,release_date,first_air_date,vote_average,vote_count,poster_path}))
      const response = Response.json({results,more:page<Math.min(500,data.total_pages)},{headers:{...headers,'Cache-Control':'public, max-age=900'}})
      ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}))
      return response
    } catch {return reply({error:stage},502)}
  }
}
