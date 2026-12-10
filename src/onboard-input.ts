import { createInterface } from "node:readline/promises";
import { stdin, stdout } from "node:process";

export type Question = {id:string; message:string; defaultValue?:string};
export interface OnboardIO {
  answer(question:Question, signal:AbortSignal):Promise<string>;
  show(message:string):void;
}
export class Cancelled extends Error {}
export class Back extends Error {}

export function terminalIO(signal:AbortSignal) {
  const terminal = createInterface({input:stdin,output:stdout,terminal:true});
  const closed = new AbortController();
  terminal.on("close",() => closed.abort());
  terminal.on("SIGINT",() => closed.abort());
  const active = AbortSignal.any([signal,closed.signal]);
  const io:OnboardIO = {
    answer:({message,defaultValue},signal) => terminal.question(
      message+(defaultValue === undefined ? "" : ` [${defaultValue}]`)+": ",{signal}),
    show:message => console.log(message),
  };
  return {io,signal:active,close:() => terminal.close()};
}

export class Prompts {
  constructor(readonly io:OnboardIO, readonly signal:AbortSignal) {}
  show(message:string) { this.io.show(message); }
  async ask(id:string,message:string,defaultValue?:string, valid:(value:string)=>boolean = value => Boolean(value),
    hint = "Enter a value.", back = false):Promise<string> {
    while (true) {
      this.signal.throwIfAborted();
      const answer = (await this.io.answer({id,message,defaultValue},this.signal)).trim() || defaultValue || "";
      this.signal.throwIfAborted();
      if (answer === ":cancel") throw new Cancelled();
      if (answer === ":back" && back) throw new Back();
      if (valid(answer)) return answer;
      this.show(hint);
    }
  }
  async choose<T extends string>(id:string,message:string,options:readonly T[],defaultValue?:T,back = false) {
    return await this.ask(id,message+" ("+options.join("/")+")",defaultValue,
      value => options.some(option => option === value),"Choose one of the listed options.",back) as T;
  }
}
