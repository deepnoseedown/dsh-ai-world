#!/usr/bin/env node
// 安全追加器 · 认知库（2026-12-17 工位7·lead）
//
// 为什么需要：认知库有多个写者，而 sf_patch 与常见脚本都是「整份读 → 整份写」，
//   无锁、无 tmp+rename。A 先读 77 条、B 期间加到 79 条、A 再写回只剩 78 条 —— B 的两条无声消失。
//   只加内容并不能免疫这件事：丢的是"别人这次追加"，不是"文件坏了"，所以不会报错。
//
// 用法：node 追加力晶.mjs <库路径> <力晶名> <正文文件> [写者名]
//   正文文件：一行或多行，末句不带 then 会自动补；单物理行必须 <450 字节。
//   整行 # 注释会先剥掉；行内 # 拒收（#wave/#amber/#scar/#crystal/#hook 占位符除外）。
// 退出码：0 成功｜2 抢锁超时｜3 重名｜4 正文不合规｜5 回读对账失败（已留备份并报出缺失项）
//
// ⚠ 2026-12-17 修：首版用 process.exit() 直接退出，**它会跳过 finally**，重名时把 .lock 留在盘上，
//   下一个写者白等 5 秒后失败。现在所有退出都走 exitCode 变量，finally 保证释放锁。
import fs from 'node:fs';
import path from 'node:path';

const [库, 名, 正文文件, 写者 = 'unknown'] = process.argv.slice(2);
if (!库 || !名 || !正文文件) {
  console.error('用法：node 追加力晶.mjs <库路径> <力晶名> <正文文件> [写者名]');
  process.exit(1);
}

const 锁 = 库 + '.lock';
let fd = null;
let 退出码 = 0;

const 等到 = Date.now() + 5000;
while (true) {
  try { fd = fs.openSync(锁, 'wx'); break; }
  catch (e) {
    if (e.code !== 'EEXIST') throw e;
    if (Date.now() > 等到) { console.error('抢锁超时：' + 锁 + ' 已存在超过 5s，别硬写'); 退出码 = 2; break; }
    await new Promise((r) => setTimeout(r, 50));
  }
}

if (退出码 === 0) {
  try {
    const 原文 = fs.readFileSync(库, 'utf8');
    const eol = 原文.includes('\r\n') ? '\r\n' : '\n';
    const lines = 原文.split(/\r?\n/);
    const 清单 = (arr) => arr.filter((l) => /^\S+:\s*$/.test(l.trim())).map((l) => l.trim().replace(/:\s*$/, ''));

    const 写前 = 清单(lines);
    if (写前.includes(名)) {
      console.error('重名：' + 名 + ' 已在库里（' + 写前.length + ' 条），拒绝追加');
      退出码 = 3;
    } else {
      const 正文 = fs.readFileSync(正文文件, 'utf8').replace(/^\uFEFF/, '').trimEnd();
      const 原始体 = 正文.split(/\r?\n/).map((s) => s.trimEnd()).filter((s) => s !== '');
      // E009651：整行 # 注释会被 load_import 的内层循环塞进定义体（外层才跳 # 行），
      //   展开后注释里的词会抢当力晶、吞掉后面真正的代码。这里先剥掉整行注释。
      const 体 = 原始体.filter((s) => !/^\s*#/.test(s));
      const 剥掉注释行 = 原始体.length - 体.length;
      // 行内 # 在吾语不是注释（词法器不接受）；只放行 #wave/#amber/#scar/#crystal/#hook 占位符
      const 内联井 = 体.filter((s) => /#/.test(s.replace(/#(?:wave|amber|scar|crystal|hook)(?![A-Za-z0-9_])/g, '')));
      const 长行 = 体.filter((s) => Buffer.byteLength(s, 'utf8') >= 450);
      if (!体.length) { console.error('正文为空' + (剥掉注释行 ? '（剥掉 ' + 剥掉注释行 + ' 行注释后）' : '')); 退出码 = 4; }
      else if (内联井.length) { console.error('正文行内有 #（吾语只认整行 # 注释，行内 # 会被当力晶；占位符 #wave 等除外）：' + 内联井[0].slice(0, 60)); 退出码 = 4; }
      else if (长行.length) { console.error('有 ' + 长行.length + ' 行 ≥450 字节（装载器首行 512 会切断）：' + 长行[0].slice(0, 40)); 退出码 = 4; }
      else {
        if (!/\bthen\s*$/.test(体[体.length - 1])) 体[体.length - 1] += ' then';

        while (lines.length && lines[lines.length - 1].trim() === '') lines.pop();
        const 新块 = ['', '# 追加·' + new Date().toISOString() + '·' + 写者, 名 + ':', ...体, ''];
        const 新文本 = lines.concat(新块).join(eol).replace(/^\uFEFF/, '');

        const 备份目录 = 'E:\\DeepSeek 工作区\\out\\原语重构\\rollback_backup';
        fs.mkdirSync(备份目录, { recursive: true });
        const 备份 = path.join(备份目录, path.basename(库) + '.bak-' + new Date().toISOString().replace(/[:.]/g, '-') + '-追加' + 名);
        fs.copyFileSync(库, 备份);

        const tmp = 库 + '.tmp-' + process.pid;
        fs.writeFileSync(tmp, 新文本, 'utf8');
        fs.renameSync(tmp, 库);

        const 写后 = 清单(fs.readFileSync(库, 'utf8').split(/\r?\n/));
        const 丢 = 写前.filter((n) => !写后.includes(n));
        const 有 = 写后.includes(名);
        console.log(JSON.stringify({
          写者, 力晶: 名, 写前条数: 写前.length, 写后条数: 写后.length,
          剥掉注释行, 新力晶已入: 有, 丢掉的旧条目: 丢, 备份,
          判: 有 && 丢.length === 0 ? '一致' : '对账失败'
        }, null, 1));
        if (!有 || 丢.length) { console.error('回读对账失败：已保留备份 ' + 备份); 退出码 = 5; }
      }
    }
  } finally {
    try { if (fd !== null) fs.closeSync(fd); } catch {}
    try { fs.unlinkSync(锁); } catch {}
  }
}

process.exit(退出码);
